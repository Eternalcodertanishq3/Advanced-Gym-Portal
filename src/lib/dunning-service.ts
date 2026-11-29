import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Subscription Dunning & Recovery Lifecycle Engine
// Automated grace period tracking, payment retry schedules, and suspension
// ═══════════════════════════════════════════════════════════════

export interface DunningEventPayload {
  subscriptionId: string;
  memberId: string;
  tenantId?: string;
  amount: number;
  failureReason?: string;
}

export const DunningService = {
  /**
   * Handles a failed subscription payment attempt (triggers grace period & reminder)
   */
  async handlePaymentFailure(payload: DunningEventPayload) {
    const { subscriptionId, memberId, failureReason } = payload;
    let { tenantId } = payload;

    logger.warn("Subscription payment failed, initiating dunning cycle", {
      subscriptionId,
      memberId,
      tenantId,
      failureReason,
    });

    if (!tenantId) {
      const subLookup = await prisma.subscription.findUnique({
        where: { id: subscriptionId },
        select: { tenantId: true },
      });
      tenantId = subLookup?.tenantId || undefined;
    }

    if (!tenantId) {
      logger.error("Tenant context missing for dunning event", undefined, { subscriptionId });
      return { success: false as const, error: "Tenant context missing for subscription" };
    }

    const { withTenantRLS } = await import("@/lib/rls");
    const result = await withTenantRLS(tenantId, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { id: subscriptionId },
        include: { member: { include: { user: true } } },
      });

      if (!sub) {
        logger.error("Subscription not found for dunning event", undefined, { subscriptionId });
        return { success: false as const, error: "Subscription not found" };
      }

      const updatedSub = await tx.subscription.update({
        where: { id: subscriptionId },
        data: { status: "GRACE" },
      });

      let createdNotif: { id: string; title: string; body: string; createdAt: Date } | null = null;
      if (sub.member?.userId) {
        createdNotif = await tx.notification.create({
          data: {
            userId: sub.member.userId,
            title: "Payment Unsuccessful — Action Required",
            body: "Your latest membership renewal could not be processed. Please update your payment method to avoid suspension.",
            type: "PAYMENT_DUE",
            tenantId: sub.tenantId,
            memberId: sub.memberId,
          },
        });
      }

      return {
        success: true as const,
        status: updatedSub.status,
        userId: sub.member?.userId || null,
        notification: createdNotif,
      };
    });

    if (result.success && result.userId && result.notification) {
      await triggerRealtimeEvent(`private-user-${result.userId}`, "notification", {
        id: result.notification.id,
        title: result.notification.title,
        body: result.notification.body,
        type: "PAYMENT_DUE",
        createdAt: result.notification.createdAt.toISOString(),
      });
      await triggerRealtimeEvent(`private-user-${result.userId}`, "subscription:updated", {
        subscriptionId,
        status: result.status,
      });
    }

    return {
      success: result.success,
      status: (result as any).status,
      error: (result as any).error,
    };
  },

  /**
   * Handles a successful payment recovery (reactivates membership and extends renewal date)
   */
  async handlePaymentRecovery(payload: {
    subscriptionId: string;
    transactionId: string;
    amount: number;
    tenantId?: string;
  }) {
    const { subscriptionId, transactionId, amount } = payload;
    let { tenantId } = payload;

    logger.info("Subscription payment recovered, restoring active status", {
      subscriptionId,
      transactionId,
      amount,
    });

    if (!tenantId) {
      const subLookup = await prisma.subscription.findUnique({
        where: { id: subscriptionId },
        select: { tenantId: true },
      });
      tenantId = subLookup?.tenantId || undefined;
    }

    if (!tenantId) {
      logger.error("Tenant context missing for dunning event", undefined, { subscriptionId });
      return { success: false as const, error: "Tenant context missing for subscription" };
    }

    const { withTenantRLS } = await import("@/lib/rls");
    const result = await withTenantRLS(tenantId, async (tx) => {
      // Idempotency guard inside transaction
      if (transactionId) {
        const existingPayment = await tx.payment.findFirst({
          where: { transactionId },
        });
        if (existingPayment) {
          return { success: true as const, status: "ACTIVE", alreadyProcessed: true, userId: null };
        }
      }

      const sub = await tx.subscription.findUnique({
        where: { id: subscriptionId },
        include: { member: true, plan: true },
      });

      if (!sub) return { success: false as const, error: "Subscription not found" };

      const now = new Date();
      const baseEnd = sub.endDate && new Date(sub.endDate) > now ? new Date(sub.endDate) : now;
      const durationDays = sub.plan?.duration || 30;
      const nextEndDate = new Date(baseEnd.getTime() + durationDays * 24 * 60 * 60 * 1000);

      const updatedSub = await tx.subscription.update({
        where: { id: subscriptionId },
        data: { status: "ACTIVE", endDate: nextEndDate },
      });

      if (sub.memberId) {
        await tx.member.update({
          where: { id: sub.memberId },
          data: { status: "ACTIVE" },
        });
      }

      await tx.payment.create({
        data: {
          memberId: sub.memberId,
          subscriptionId: sub.id,
          amount,
          tax: 0,
          discount: 0,
          total: amount,
          method: "CARD",
          status: "COMPLETED",
          receiptNo: `REC-DUN-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
          transactionId,
          tenantId: sub.tenantId,
        },
      });

      return {
        success: true as const,
        status: updatedSub.status,
        userId: sub.member?.userId || null,
        tenantId: sub.tenantId,
      };
    });

    if (result.success && !(result as any).alreadyProcessed && (result as any).userId) {
      await triggerRealtimeEvent(`private-user-${(result as any).userId}`, "subscription:updated", {
        subscriptionId,
        status: result.status,
      });
    }

    return {
      success: result.success,
      status: (result as any).status,
      alreadyProcessed: (result as any).alreadyProcessed,
      error: (result as any).error,
    };
  },

  /**
   * Suspends overdue subscriptions whose grace period (e.g. 7 days) has expired in bounded batches.
   * Uses the earliest active PAYMENT_DUE notification timestamp (or subscription endDate) rather than mutable updatedAt.
   */
  async processOverdueSuspensions(gracePeriodDays = 7) {
    const cutoffDate = new Date(Date.now() - gracePeriodDays * 24 * 60 * 60 * 1000);
    const { withTenantRLS } = await import("@/lib/rls");
    const BATCH_SIZE = 250;
    let suspendedCount = 0;
    let cursorId: string | undefined;

    while (true) {
      const batchOutcome = await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
        const graceSubs = await tx.subscription.findMany({
          where: {
            status: "GRACE",
          },
          orderBy: { id: "asc" },
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          take: BATCH_SIZE,
          select: { id: true, memberId: true, endDate: true, updatedAt: true },
        });

        if (graceSubs.length === 0) {
          return { processed: 0, suspended: 0, nextCursor: undefined as string | undefined };
        }

        const memberIds = graceSubs.map((s) => s.memberId).filter(Boolean);
        const dueNotifs = await tx.notification.findMany({
          where: {
            memberId: { in: memberIds },
            type: "PAYMENT_DUE",
          },
          orderBy: { createdAt: "desc" },
          select: { memberId: true, createdAt: true },
        });

        const latestDueByMember = new Map<string, Date>();
        for (const n of dueNotifs) {
          if (n.memberId && !latestDueByMember.has(n.memberId)) {
            latestDueByMember.set(n.memberId, n.createdAt);
          }
        }

        const expiredSubs = graceSubs.filter((sub) => {
          const graceStart = latestDueByMember.get(sub.memberId) ?? sub.endDate ?? sub.updatedAt;
          return graceStart <= cutoffDate;
        });

        if (expiredSubs.length > 0) {
          const subIds = expiredSubs.map((s) => s.id);
          const expiredMemberIds = expiredSubs.map((s) => s.memberId).filter(Boolean);

          await tx.subscription.updateMany({
            where: { id: { in: subIds } },
            data: { status: "CANCELLED" },
          });

          if (expiredMemberIds.length > 0) {
            await tx.member.updateMany({
              where: { id: { in: expiredMemberIds } },
              data: { status: "FROZEN" },
            });
          }
        }

        return {
          processed: graceSubs.length,
          suspended: expiredSubs.length,
          nextCursor: graceSubs[graceSubs.length - 1].id,
        };
      });

      suspendedCount += batchOutcome.suspended;
      cursorId = batchOutcome.nextCursor;
      if (batchOutcome.processed < BATCH_SIZE || !cursorId) break;
    }

    return { suspendedCount };
  },
};

export default DunningService;
