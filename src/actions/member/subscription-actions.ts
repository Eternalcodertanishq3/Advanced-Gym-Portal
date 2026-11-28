"use server";

import prisma from "@/lib/prisma";
import { auth } from "@/auth";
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
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "MEMBER") {
    return { success: false, error: "Only members can subscribe to plans." };
  }

  try {
    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: {
        user: { select: { branchId: true, tenantId: true } },
        subscription: { select: { id: true, status: true, endDate: true } },
      },
    });

    if (!member) {
      return { success: false, error: "Member profile not found." };
    }

    const tenantId = session.user.tenantId || member.user.tenantId || null;

    // Rule 4: Block early renewals when > 30 days remain on an active subscription
    if (member.subscription && member.subscription.status === "ACTIVE") {
      const now = new Date();
      const end = new Date(member.subscription.endDate);
      if (end > now) {
        const daysRemaining = Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        if (daysRemaining > 30) {
          return {
            success: false,
            error: `Early renewal is locked. Renewal window opens 30 days before expiration (${daysRemaining} days remaining).`,
          };
        }
      }
    }

    const plan = await prisma.plan.findUnique({ where: { id: planId } });
    if (!plan || !plan.isActive) {
      return { success: false, error: "Plan not found or inactive." };
    }

    if (tenantId && plan.tenantId && plan.tenantId !== tenantId) {
      return { success: false, error: "Forbidden: Plan does not belong to this gym." };
    }

    const activeBranchId = branchId || member.user.branchId;
    if (!activeBranchId) {
      return { success: false, error: "Please select a branch first." };
    }

    const branch = await prisma.branch.findUnique({ where: { id: activeBranchId } });
    if (!branch || (tenantId && branch.tenantId && branch.tenantId !== tenantId)) {
      return { success: false, error: "Invalid branch selected." };
    }

    await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      if (!member.user.branchId && branchId) {
        await tx.user.update({
          where: { id: session.user.id },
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
          userId: session.user.id,
          tenantId,
          action: "UPGRADE",
          entityType: "SUBSCRIPTION",
          entityId: member.id,
          newValue: { plan: plan.name, amount: Number(plan.price) },
        },
      });
    });

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "payment:updated", {
        memberId: member.id,
      });
    }

    revalidatePath("/member");
    revalidatePath("/super-admin/audit-logs");
    return { success: true };
  } catch (error: unknown) {
    console.error("Subscription failed:", error);
    return { success: false, error: "Failed to process subscription." };
  }
}

export async function getMemberSubscriptionDetails() {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Not authenticated" };

  try {
    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: {
        subscription: {
          include: { plan: true },
        },
        payments: {
          orderBy: { createdAt: "desc" },
          take: 50,
        },
      },
    });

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
