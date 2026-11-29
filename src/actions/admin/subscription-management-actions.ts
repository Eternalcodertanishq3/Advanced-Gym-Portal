"use server";

import { revalidatePath } from "next/cache";
import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getSubscriptions(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = { deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }
    if (ctx.role !== "SUPER_ADMIN" && ctx.branchId) {
      whereClause.branchId = ctx.branchId;
    }

    if (search) {
      whereClause.member = {
        user: {
          OR: [
            { firstName: { contains: search, mode: "insensitive" } },
            { lastName: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
          ],
        },
      };
    }

    const [subscriptions, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.subscription.findMany({
          where: whereClause,
          include: {
            member: {
              include: {
                user: { select: { firstName: true, lastName: true, email: true } },
              },
            },
            plan: true,
          },
          orderBy: { startDate: "desc" },
          skip,
          take: safeLimit,
        }),
        tx.subscription.count({ where: whereClause }),
      ]),
    );

    return {
      success: true,
      data: {
        subscriptions,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      },
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createSubscription(data: {
  memberId: string;
  planId: string;
  startDate: Date;
  endDate: Date;
}) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const { branchId } = await getBranchContext();
    const tenantId = ctx.tenantId;

    const { sub, memberUserId, effectiveTenantId } = await withTenantRLS(
      ctx.rlsScope,
      async (tx) => {
        const [plan, member] = await Promise.all([
          tx.plan.findUnique({ where: { id: data.planId } }),
          tx.member.findUnique({
            where: { id: data.memberId },
            include: {
              user: { select: { id: true, tenantId: true, branchId: true } },
              subscription: { select: { status: true, endDate: true } },
            },
          }),
        ]);

        if (!plan) throw new Error("Plan not found");
        if (!member) throw new Error("Member not found");

        if (ctx.role !== "SUPER_ADMIN") {
          if (
            (member.tenantId !== tenantId && member.user.tenantId !== tenantId) ||
            (plan.tenantId && plan.tenantId !== tenantId)
          ) {
            throw new Error("Forbidden: Cross-tenant subscription operation denied");
          }
        }

        // Rule 4: Enforce 30-day renewal window if an active subscription already exists
        if (member.subscription && member.subscription.status === "ACTIVE") {
          const now = new Date();
          const end = new Date(member.subscription.endDate);
          if (end > now) {
            const daysRemaining = Math.ceil(
              (end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
            );
            if (daysRemaining > 30) {
              throw new Error(
                `Renewal option opens 30 days before expiration (${daysRemaining} days remaining).`,
              );
            }
          }
        }

        const resolvedTenantId = tenantId || member.tenantId || member.user.tenantId || null;

        const upserted = await tx.subscription.upsert({
          where: { memberId: data.memberId },
          update: {
            planId: data.planId,
            branchId: branchId || member.user.branchId || null,
            startDate: data.startDate,
            endDate: data.endDate,
            amount: plan.price,
            status: "ACTIVE",
            tenantId: resolvedTenantId,
          },
          create: {
            memberId: data.memberId,
            planId: data.planId,
            branchId: branchId || member.user.branchId || null,
            startDate: data.startDate,
            endDate: data.endDate,
            amount: plan.price,
            status: "ACTIVE",
            tenantId: resolvedTenantId,
          },
        });

        await tx.member.update({
          where: { id: data.memberId },
          data: { status: "ACTIVE" },
        });

        return { sub: upserted, memberUserId: member.user.id, effectiveTenantId: resolvedTenantId };
      },
    );

    await triggerRealtimeEvent(`private-user-${memberUserId}`, "subscription:updated", {
      subscriptionId: sub.id,
      status: "ACTIVE",
    });
    if (effectiveTenantId) {
      await triggerRealtimeEvent(`private-tenant-${effectiveTenantId}`, "member:updated", {
        memberId: data.memberId,
      });
    }

    revalidatePath("/admin/members");
    revalidatePath(`/admin/members/${data.memberId}`);
    revalidatePath("/admin");
    return { success: true, data: sub };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
