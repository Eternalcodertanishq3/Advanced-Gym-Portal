"use server";

import { requireActionContext } from "@/lib/action-utils";
import { revalidatePath } from "next/cache";
import { serializeData } from "@/lib/utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

/**
 * Subscribe a member to a plan atomically while enforcing Rule 4 renewal safeguards.
 */
export async function subscribeToPlan({
  planId,
  paymentMethod = "CASH",
  branchId,
}: {
  planId: string;
  paymentMethod?: string;
  branchId?: string;
}) {
  try {
    const ctx = await requireActionContext(["MEMBER"]);
    const tenantId = ctx.tenantId!;

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId },
        include: {
          user: { select: { branchId: true, tenantId: true } },
          subscription: { select: { id: true, status: true, endDate: true } },
        },
      });

      if (!member) {
        return { error: "Member profile not found." as const };
      }

      // Rule 4: Block early renewals when > 30 days remain on an active subscription
      if (member.subscription && member.subscription.status === "ACTIVE") {
        const now = new Date();
        const end = new Date(member.subscription.endDate);
        if (end > now) {
          const daysRemaining = Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
          if (daysRemaining > 30) {
            return {
              error: `Early renewal is locked. Renewal window opens 30 days before expiration (${daysRemaining} days remaining).`,
            };
          }
        }
      }

      const plan = await tx.plan.findUnique({ where: { id: planId } });
      if (!plan || !plan.isActive) {
        return { error: "Plan not found or inactive." as const };
      }

      if (plan.tenantId && plan.tenantId !== tenantId) {
        return { error: "Forbidden: Plan does not belong to this gym." as const };
      }

      const activeBranchId = branchId || member.user.branchId;
      if (!activeBranchId) {
        return { error: "Please select a branch first." as const };
      }

      const branch = await tx.branch.findUnique({ where: { id: activeBranchId } });
      if (!branch || branch.tenantId !== tenantId) {
        return { error: "Invalid branch selected." as const };
      }

      if (!member.user.branchId && branchId) {
        await tx.user.update({
          where: { id: ctx.userId },
          data: { branchId },
        });
      }

      const startDate = new Date();
      const endDate = new Date(startDate.getTime() + plan.duration * 24 * 60 * 60 * 1000);

      // Only create/update subscription to PENDING if there isn't an active unexpired subscription
      const keepActiveStatus =
        member.subscription?.status === "ACTIVE" &&
        new Date(member.subscription.endDate) > startDate;

      const sub = keepActiveStatus
        ? member.subscription!
        : await tx.subscription.upsert({
            where: { memberId: member.id },
            update: {
              planId: plan.id,
              branchId: activeBranchId,
              startDate,
              endDate,
              amount: plan.price,
              status: "PENDING",
              tenantId,
            },
            create: {
              memberId: member.id,
              planId: plan.id,
              branchId: activeBranchId,
              startDate,
              endDate,
              amount: plan.price,
              status: "PENDING",
              tenantId,
            },
          });

      await tx.payment.create({
        data: {
          memberId: member.id,
          subscriptionId: sub.id,
          branchId: activeBranchId,
          tenantId,
          amount: plan.price,
          total: plan.price,
          method: paymentMethod as any,
          type: "SUBSCRIPTION",
          status: "PENDING",
          receiptNo: `REC-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
          description: `Subscription to ${plan.name}`,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId,
          action: "UPGRADE",
          entityType: "SUBSCRIPTION",
          entityId: member.id,
          newValue: { plan: plan.name, amount: Number(plan.price) },
        },
      });

      return { memberId: member.id };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    await triggerRealtimeEvent(`private-tenant-${tenantId}`, "payment:updated", {
      memberId: outcome.memberId,
    });

    revalidatePath("/member");
    revalidatePath("/super-admin/audit-logs");
    return { success: true };
  } catch (error: unknown) {
    console.error("Subscription failed:", error);
    return { success: false, error: "Failed to process subscription." };
  }
}

export async function getMemberSubscriptionDetails() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          subscription: {
            include: { plan: true },
          },
          payments: {
            orderBy: { createdAt: "desc" },
            take: 50,
          },
        },
      }),
    );

    if (!member) return { success: false, error: "Member profile not found" };

    return {
      success: true,
      data: serializeData({
        subscription: member.subscription,
        payments: member.payments,
      }),
    };
  } catch (error: unknown) {
    console.error("Error fetching subscription details:", error);
    return { success: false, error: "Failed to fetch details" };
  }
}
