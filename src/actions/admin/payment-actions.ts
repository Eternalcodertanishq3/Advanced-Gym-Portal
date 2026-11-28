"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { getBranchContext } from "@/lib/action-utils";
import { auth } from "@/auth";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getPayments(page = 1, limit = 10, status?: string) {
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const { branchId, role, user } = await getBranchContext();

    const whereClause: any = { deletedAt: null };
    if (status) {
      whereClause.status = status;
    }

    if (role !== "SUPER_ADMIN" && user.tenantId) {
      whereClause.tenantId = user.tenantId;
    }

    if (branchId) {
      whereClause.OR = [{ branchId }, { member: { user: { branchId } } }];
    }

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where: whereClause,
        include: {
          member: {
            include: {
              user: { select: { firstName: true, lastName: true, email: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: safeLimit,
      }),
      prisma.payment.count({ where: whereClause }),
    ]);

    return {
      success: true,
      data: serializeData({
        payments,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      }),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createPayment(data: {
  memberId: string;
  subscriptionId?: string;
  amount: number;
  method: any;
  receiptNo: string;
  transactionId?: string;
}) {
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
  if (!Number.isFinite(data.amount) || data.amount <= 0) {
    return { success: false, error: "Payment amount must be positive" };
  }
  try {
    const tenantId = session.user.tenantId || null;
    const { withTenantRLS } = await import("@/lib/rls");

    const member = await prisma.member.findFirst({
      where: {
        id: data.memberId,
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
      },
      include: { user: { select: { id: true, branchId: true, tenantId: true } } },
    });

    if (!member) {
      return { success: false, error: "Member not found" };
    }

    const effectiveTenantId = tenantId || member.user.tenantId || null;

    const payment = await withTenantRLS(effectiveTenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      if (data.receiptNo) {
        const existing = await tx.payment.findFirst({
          where: { receiptNo: data.receiptNo },
        });
        if (existing) return existing;
      }

      return tx.payment.create({
        data: {
          memberId: data.memberId,
          subscriptionId: data.subscriptionId,
          branchId: member.user.branchId || session.user.branchId || null,
          tenantId: effectiveTenantId,
          amount: data.amount,
          tax: 0,
          discount: 0,
          total: data.amount,
          method: data.method,
          status: "COMPLETED",
          receiptNo:
            data.receiptNo || `REC-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
          transactionId: data.transactionId,
        },
      });
    });

    await triggerRealtimeEvent(`private-user-${member.user.id}`, "payment:updated", {
      paymentId: payment.id,
      status: payment.status,
    });
    if (effectiveTenantId) {
      await triggerRealtimeEvent(`private-tenant-${effectiveTenantId}`, "payment:updated", {
        paymentId: payment.id,
      });
    }

    revalidatePath("/admin/payments");
    return { success: true, data: serializeData(payment) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getPaymentStats() {
  try {
    const { branchId, role, user } = await getBranchContext();

    const whereClause: any = { deletedAt: null };
    if (role !== "SUPER_ADMIN" && user.tenantId) {
      whereClause.tenantId = user.tenantId;
    }
    if (branchId) {
      whereClause.OR = [{ branchId }, { member: { user: { branchId } } }];
    }

    const [totalRevenue, pendingDues, totalTransactions] = await Promise.all([
      prisma.payment.aggregate({
        _sum: { total: true },
        where: { ...whereClause, status: "COMPLETED" },
      }),
      prisma.payment.aggregate({
        _sum: { total: true },
        where: { ...whereClause, status: "PENDING" },
      }),
      prisma.payment.count({
        where: { ...whereClause, status: "COMPLETED" },
      }),
    ]);

    return {
      success: true,
      data: {
        totalRevenue: Number(totalRevenue._sum.total || 0),
        pendingDues: Number(pendingDues._sum.total || 0),
        totalTransactions,
      },
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
