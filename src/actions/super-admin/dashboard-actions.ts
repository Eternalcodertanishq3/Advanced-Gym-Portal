"use server";

import { ensurePermission } from "@/lib/permissions";
import prisma from "@/lib/prisma";
import { Role } from "@prisma/client";
import { serializeData } from "@/lib/utils";

export async function getDashboardStats() {
  await ensurePermission("manage:system");
  try {
    const today = new Date();
    const last7Days = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
    const prev7Days = new Date(today.getTime() - 14 * 24 * 60 * 60 * 1000);

    const [
      revenueResult,
      activeMembersCount,
      activeStaffCount,
      recentLogs,
      dailyRevenueRows,
      dailyMemberRows,
      prevRevenue,
      prevMembers,
      activeBranches,
      activeBranchesList,
      revenueByBranch,
    ] = await Promise.all([
      prisma.payment.aggregate({
        _sum: { total: true },
        where: { status: "COMPLETED", deletedAt: null },
      }),
      prisma.member.count({
        where: { status: "ACTIVE", deletedAt: null },
      }),
      prisma.user.count({
        where: {
          role: {
            in: [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPTIONIST, Role.TRAINER, Role.WORKER],
          },
          status: "ACTIVE",
          deletedAt: null,
        },
      }),
      prisma.auditLog.findMany({
        take: 5,
        orderBy: { createdAt: "desc" },
        include: { user: { select: { firstName: true, lastName: true, email: true } } },
      }),
      prisma.$queryRaw<Array<{ day: Date; revenue: string | number }>>`
        SELECT DATE_TRUNC('day', "createdAt") AS day, COALESCE(SUM("total"), 0) AS revenue
        FROM "payments"
        WHERE "status" = 'COMPLETED' AND "deletedAt" IS NULL AND "createdAt" >= ${last7Days}
        GROUP BY DATE_TRUNC('day', "createdAt")
        ORDER BY day ASC
      `,
      prisma.$queryRaw<Array<{ day: Date; count: bigint | number }>>`
        SELECT DATE_TRUNC('day', "joinDate") AS day, COUNT(*)::bigint AS count
        FROM "members"
        WHERE "deletedAt" IS NULL AND "joinDate" >= ${last7Days}
        GROUP BY DATE_TRUNC('day', "joinDate")
        ORDER BY day ASC
      `,
      prisma.payment.aggregate({
        _sum: { total: true },
        where: {
          status: "COMPLETED",
          deletedAt: null,
          createdAt: { gte: prev7Days, lt: last7Days },
        },
      }),
      prisma.member.count({
        where: { joinDate: { gte: prev7Days, lt: last7Days }, deletedAt: null },
      }),
      prisma.branch.count({
        where: { status: "ACTIVE" },
      }),
      prisma.branch.findMany({
        where: { status: "ACTIVE" },
        select: {
          id: true,
          name: true,
          _count: {
            select: { users: { where: { role: "MEMBER", status: "ACTIVE" } } },
          },
        },
        take: 50,
      }),
      prisma.payment.groupBy({
        by: ["branchId"],
        where: { status: "COMPLETED", deletedAt: null },
        _sum: { total: true },
      }),
    ]);

    const branchComparison = activeBranchesList.map((b) => {
      const revenue = revenueByBranch.find((r) => r.branchId === b.id)?._sum?.total || 0;
      return {
        name: b.name,
        members: b._count.users,
        revenue: Number(revenue),
      };
    });

    const totalRevenue = Number(revenueResult._sum.total || 0);
    const previousRevenueValue = Number(prevRevenue._sum.total || 0);

    const revenueSparkline = Array(7).fill(0);
    const membersSparkline = Array(7).fill(0);

    for (const r of dailyRevenueRows) {
      const dayIdx = Math.floor(
        (new Date(r.day).getTime() - last7Days.getTime()) / (24 * 60 * 60 * 1000),
      );
      if (dayIdx >= 0 && dayIdx < 7) revenueSparkline[dayIdx] += Number(r.revenue || 0);
    }

    for (const m of dailyMemberRows) {
      const dayIdx = Math.floor(
        (new Date(m.day).getTime() - last7Days.getTime()) / (24 * 60 * 60 * 1000),
      );
      if (dayIdx >= 0 && dayIdx < 7) membersSparkline[dayIdx] += Number(m.count || 0);
    }

    const revenueTrend =
      previousRevenueValue === 0
        ? "+0.0%"
        : `${(((totalRevenue - previousRevenueValue) / previousRevenueValue) * 100).toFixed(1)}%`;

    const membersTrend =
      prevMembers === 0
        ? "New"
        : `${(((activeMembersCount - prevMembers) / prevMembers) * 100).toFixed(1)}%`;

    return {
      success: true,
      stats: serializeData({
        totalRevenue,
        activeMembersCount,
        activeStaffCount,
        activeBranches,
        revenueTrend,
        membersTrend,
        revenueSparkline,
        membersSparkline,
        branchComparison,
      }),
      recentLogs: serializeData(recentLogs),
    };
  } catch (error: unknown) {
    console.error("Failed to fetch dashboard stats:", error);
    return { success: false, error: "Failed to load dashboard metrics" };
  }
}

export async function getSystemHealth() {
  await ensurePermission("manage:system");
  try {
    const now = new Date();

    const dbStart = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    const dbLatency = Date.now() - dbStart;

    const failedPayments = await prisma.payment.count({
      where: {
        status: "FAILED",
        createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
      },
    });

    const failedBackups = await prisma.backup.count({
      where: {
        status: "FAILED",
        createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
      },
    });

    return {
      success: true,
      data: {
        database: {
          status: dbLatency < 100 ? "Optimal" : "Degraded",
          latency: dbLatency,
          health: Math.max(0, 100 - dbLatency / 10),
        },
        payments: {
          status: failedPayments === 0 ? "Active" : "Issues Detected",
          stuckCount: failedPayments,
          health: Math.max(0, 100 - failedPayments * 10),
        },
        system: {
          status: failedBackups === 0 ? "Operational" : "Backup Failed",
          errorCount: failedBackups,
          health: Math.max(0, 100 - failedBackups * 20),
        },
      },
    };
  } catch {
    return {
      success: false,
      error: "System health check failed",
    };
  }
}
