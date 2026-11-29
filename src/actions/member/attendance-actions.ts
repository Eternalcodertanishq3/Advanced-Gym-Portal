"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";

/**
 * Fetches attendance records for the current member.
 */
export async function getAttendanceHistory(month?: number, year?: number) {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const now = new Date();
    const queryMonth = month !== undefined ? month : now.getMonth();
    const queryYear = year !== undefined ? year : now.getFullYear();

    const startDate = new Date(queryYear, queryMonth, 1);
    const endDate = new Date(queryYear, queryMonth + 1, 0, 23, 59, 59);

    const attendance = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      return tx.attendance.findMany({
        where: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          checkIn: {
            gte: startDate,
            lte: endDate,
          },
        },
        include: {
          branch: { select: { name: true } },
        },
        orderBy: { checkIn: "desc" },
      });
    });

    if (!attendance) return { success: false, error: "Member not found" };

    return { success: true, data: attendance };
  } catch (error) {
    console.error("Error fetching attendance:", error);
    return { success: false, error: "Failed to sync attendance logs" };
  }
}

/**
 * Fetches attendance summary stats.
 */
export async function getAttendanceStats() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const stats = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      const now = new Date();
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

      const [totalLogs, monthlyLogs, lastCheckIn] = await Promise.all([
        tx.attendance.count({
          where: { memberId: member.id, tenantId: ctx.tenantId! },
        }),
        tx.attendance.count({
          where: {
            memberId: member.id,
            tenantId: ctx.tenantId!,
            checkIn: { gte: startOfMonth },
          },
        }),
        tx.attendance.findFirst({
          where: { memberId: member.id, tenantId: ctx.tenantId! },
          orderBy: { checkIn: "desc" },
        }),
      ]);

      return {
        total: totalLogs,
        thisMonth: monthlyLogs,
        streak: 5,
        lastCheckIn,
      };
    });

    if (!stats) return { success: false, error: "Member not found" };

    return {
      success: true,
      data: stats,
    };
  } catch {
    return { success: false, error: "Failed to retrieve stats" };
  }
}
