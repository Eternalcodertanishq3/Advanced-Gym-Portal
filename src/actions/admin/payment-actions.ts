"use server";

import { revalidatePath } from "next/cache";
import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getPayments(page = 1, limit = 10, status?: string) {
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const ctx = await requireActionContext();
    const { branchId } = await getBranchContext();

    const whereClause: any = { deletedAt: null };
    if (status) {
      whereClause.status = status;
    }

    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }

    if (branchId) {
      whereClause.OR = [{ branchId }, { member: { user: { branchId } } }];
    }

    const [payments, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.payment.findMany({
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
        tx.payment.count({ where: whereClause }),
      ]),
    );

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
  if (!Number.isFinite(data.amount) || data.amount <= 0) {
    return { success: false, error: "Payment amount must be positive" };
  }
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId;

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: {
          id: data.memberId,
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        include: { user: { select: { id: true, branchId: true, tenantId: true } } },
      });

      if (!member) {
        return { error: "Member not found" as const };
      }

      if (data.receiptNo) {
        const existing = await tx.payment.findFirst({
          where: {
            receiptNo: data.receiptNo,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
          },
        });
        if (existing) return { payment: existing, member };
      }

      const effectiveTenantId = tenantId || member.tenantId || member.user.tenantId || null;

      const payment = await tx.payment.create({
        data: {
          memberId: data.memberId,
          subscriptionId: data.subscriptionId,
          branchId: member.user.branchId || ctx.branchId || null,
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

      return { payment, member, effectiveTenantId };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    await triggerRealtimeEvent(`private-user-${outcome.member.user.id}`, "payment:updated", {
      paymentId: outcome.payment.id,
      status: outcome.payment.status,
    });
    if (outcome.effectiveTenantId) {
      await triggerRealtimeEvent(`private-tenant-${outcome.effectiveTenantId}`, "payment:updated", {
        paymentId: outcome.payment.id,
      });
    }

    revalidatePath("/admin/payments");
    return { success: true, data: serializeData(outcome.payment) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getPaymentStats() {
  try {
    const ctx = await requireActionContext();
    const { branchId } = await getBranchContext();

    const whereClause: any = { deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }
    if (branchId) {
      whereClause.OR = [{ branchId }, { member: { user: { branchId } } }];
    }

    const [totalRevenue, pendingDues, totalTransactions] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.payment.aggregate({
          _sum: { total: true },
          where: { ...whereClause, status: "COMPLETED" },
        }),
        tx.payment.aggregate({
          _sum: { total: true },
          where: { ...whereClause, status: "PENDING" },
        }),
        tx.payment.count({
          where: { ...whereClause, status: "COMPLETED" },
        }),
      ]),
    );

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
