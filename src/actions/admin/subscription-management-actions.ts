"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { getBranchContext } from "@/lib/action-utils";
import { auth } from "@/auth";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getSubscriptions(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = { deletedAt: null };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      whereClause.tenantId = session.user.tenantId;
    }
    if (session.user.role !== "SUPER_ADMIN" && session.user.branchId) {
      whereClause.branchId = session.user.branchId;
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

    const [subscriptions, total] = await Promise.all([
      prisma.subscription.findMany({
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
      prisma.subscription.count({ where: whereClause }),
    ]);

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
    const { branchId, role, user } = await getBranchContext();
    const tenantId = user.tenantId || null;

    const [plan, member] = await Promise.all([
      prisma.plan.findUnique({ where: { id: data.planId } }),
      prisma.member.findUnique({
        where: { id: data.memberId },
        include: {
          user: { select: { id: true, tenantId: true, branchId: true } },
          subscription: { select: { status: true, endDate: true } },
        },
      }),
    ]);

    if (!plan) throw new Error("Plan not found");
    if (!member) throw new Error("Member not found");

    if (role !== "SUPER_ADMIN" && tenantId) {
      if (
        (member.user.tenantId && member.user.tenantId !== tenantId) ||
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
        const daysRemaining = Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        if (daysRemaining > 30) {
          throw new Error(
            `Renewal option opens 30 days before expiration (${daysRemaining} days remaining).`,
          );
        }
      }
    }

    const sub = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const upserted = await tx.subscription.upsert({
        where: { memberId: data.memberId },
        update: {
          planId: data.planId,
          branchId: branchId || member.user.branchId || null,
          startDate: data.startDate,
          endDate: data.endDate,
          amount: plan.price,
          status: "ACTIVE",
          tenantId: tenantId || member.user.tenantId || null,
        },
        create: {
          memberId: data.memberId,
          planId: data.planId,
          branchId: branchId || member.user.branchId || null,
          startDate: data.startDate,
          endDate: data.endDate,
          amount: plan.price,
          status: "ACTIVE",
          tenantId: tenantId || member.user.tenantId || null,
        },
      });

      await tx.member.update({
        where: { id: data.memberId },
        data: { status: "ACTIVE" },
      });

      return upserted;
    });

    await triggerRealtimeEvent(`private-user-${member.user.id}`, "subscription:updated", {
      subscriptionId: sub.id,
      status: "ACTIVE",
    });
    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "member:updated", {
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
