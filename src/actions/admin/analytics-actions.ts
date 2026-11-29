"use server";

import { prisma } from "@/lib/prisma";
import { getBranchContext, ensureSuperAdmin, requireActionContext } from "@/lib/action-utils";
import { Prisma } from "@prisma/client";

export async function getDashboardStats() {
  try {
    const now = new Date();
    const startOfToday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const startOfLastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const endOfLastMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999),
    );
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
      "WORKER",
    ]);
    const { branchId } = await getBranchContext();
    const role = ctx.role;
    const user = ctx.user;
    const tenantFilter = role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {};
    const branchFilter = branchId ? { branchId } : {};
    const userBranchFilter = branchId ? { user: { branchId } } : {};

    const [
      totalMembers,
      activeMembersCount,
      totalTrainers,
      activeClasses,
      thisMonthAgg,
      lastMonthAgg,
      todayAgg,
      todayCheckins,
      pendingPayments,
      newMembersThisMonth,
      expiringSoon,
      attendanceSparkline,
      revenueSparklineRows,
      uniqueCheckinsMonth,
      lastMonthMembers,
    ] = await Promise.all([
      prisma.member.count({ where: { ...tenantFilter, ...userBranchFilter, deletedAt: null } }),
      prisma.subscription.count({
        where: {
          ...tenantFilter,
          ...branchFilter,
          status: "ACTIVE",
          endDate: { gte: now },
        },
      }),
      prisma.trainer.count({
        where: {
          isActive: true,
          ...tenantFilter,
          user: {
            ...tenantFilter,
            ...(branchId ? { branchId } : {}),
          },
        },
      }),
      prisma.gymClass.count({ where: { ...tenantFilter, ...branchFilter, isActive: true } }),
      prisma.payment.aggregate({
        _sum: { total: true },
        where: {
          ...tenantFilter,
          ...branchFilter,
          status: "COMPLETED",
          createdAt: { gte: startOfMonth },
        },
      }),
      prisma.payment.aggregate({
        _sum: { total: true },
        where: {
          ...tenantFilter,
          ...branchFilter,
          status: "COMPLETED",
          createdAt: { gte: startOfLastMonth, lte: endOfLastMonth },
        },
      }),
      prisma.payment.aggregate({
        _sum: { total: true },
        where: {
          ...tenantFilter,
          ...branchFilter,
          status: "COMPLETED",
          createdAt: { gte: startOfToday },
        },
      }),
      prisma.attendance.count({
        where: { ...tenantFilter, ...branchFilter, date: { gte: startOfToday } },
      }),
      prisma.payment.count({ where: { ...tenantFilter, ...branchFilter, status: "PENDING" } }),
      prisma.member.count({
        where: {
          ...tenantFilter,
          ...userBranchFilter,
          deletedAt: null,
          joinDate: { gte: startOfMonth },
        },
      }),
      prisma.subscription.count({
        where: {
          ...tenantFilter,
          ...branchFilter,
          endDate: {
            gte: now,
            lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
          },
        },
      }),
      prisma.attendance.groupBy({
        by: ["date"],
        where: { ...tenantFilter, ...branchFilter, date: { gte: sevenDaysAgo } },
        _count: { _all: true },
        orderBy: { date: "asc" },
      }),
      prisma.$queryRaw<Array<{ day: Date; revenue: string | number }>>`
        SELECT DATE_TRUNC('day', "createdAt") AS day, COALESCE(SUM("total"), 0) AS revenue
        FROM "payments"
        WHERE "status" = 'COMPLETED'
          AND "deletedAt" IS NULL
          AND "createdAt" >= ${sevenDaysAgo}
          ${role !== "SUPER_ADMIN" && user.tenantId ? Prisma.sql`AND "tenantId" = ${user.tenantId}` : Prisma.empty}
          ${branchId ? Prisma.sql`AND "branchId" = ${branchId}` : Prisma.empty}
        GROUP BY DATE_TRUNC('day', "createdAt")
        ORDER BY day ASC
      `,
      prisma.attendance.count({
        where: { ...tenantFilter, ...branchFilter, date: { gte: startOfMonth } },
      }),
      prisma.member.count({
        where: {
          ...tenantFilter,
          ...userBranchFilter,
          deletedAt: null,
          joinDate: { lt: startOfMonth },
        },
      }),
    ]);

    const monthlyRevenue = Number(thisMonthAgg._sum.total || 0);
    const lastMonthRevenue = Number(lastMonthAgg._sum.total || 0);
    const todayRevenue = Number(todayAgg._sum.total || 0);

    let revenueGrowth = 0;
    if (lastMonthRevenue > 0) {
      revenueGrowth = ((monthlyRevenue - lastMonthRevenue) / lastMonthRevenue) * 100;
    } else if (monthlyRevenue > 0) {
      revenueGrowth = 100;
    }

    const daysPassed = now.getDate();
    let attendanceRate = 0;
    if (activeMembersCount > 0 && daysPassed > 0) {
      attendanceRate = (uniqueCheckinsMonth / (activeMembersCount * daysPassed)) * 100;
    }

    let memberGrowth = 0;
    if (lastMonthMembers > 0) {
      memberGrowth = ((totalMembers - lastMonthMembers) / lastMonthMembers) * 100;
    } else if (totalMembers > 0) {
      memberGrowth = 100;
    }

    const conversionRate = totalMembers > 0 ? (newMembersThisMonth / totalMembers) * 100 : 0;

    return {
      success: true,
      data: {
        totalMembers,
        activeMembers: activeMembersCount,
        totalTrainers,
        monthlyRevenue,
        revenueGrowth: Number(revenueGrowth.toFixed(1)),
        memberGrowth: Number(memberGrowth.toFixed(1)),
        attendanceRate: Number(attendanceRate.toFixed(1)),
        conversionRate: Number(conversionRate.toFixed(1)),
        activeClasses,
        todayRevenue,
        todayAttendance: todayCheckins,
        pendingPayments,
        newMembersThisMonth,
        expiringSoon,
        attendanceSparkline: attendanceSparkline.map((a) => a._count._all),
        revenueSparkline: revenueSparklineRows.map((p) => Number(p.revenue || 0)),
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching dashboard stats:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) ||
        "Failed to fetch dashboard stats",
    };
  }
}

export async function getAnalyticsChartsData() {
  try {
    const now = new Date();
    const sixMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
      "WORKER",
    ]);
    const { branchId } = await getBranchContext();
    const role = ctx.role;
    const user = ctx.user;
    const tenantFilter = role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {};
    const branchFilter = branchId ? { branchId } : {};

    const [
      monthlyRevenueRows,
      memberJoinsBefore,
      monthlyMemberJoins,
      planDistribution,
      attendanceByDowRows,
      plans,
    ] = await Promise.all([
      prisma.$queryRaw<Array<{ month: Date; revenue: string | number }>>`
          SELECT DATE_TRUNC('month', "createdAt") AS month, COALESCE(SUM("total"), 0) AS revenue
          FROM "payments"
          WHERE "status" = 'COMPLETED'
            AND "deletedAt" IS NULL
            AND "createdAt" >= ${sixMonthsAgo}
            ${role !== "SUPER_ADMIN" && user.tenantId ? Prisma.sql`AND "tenantId" = ${user.tenantId}` : Prisma.empty}
            ${branchId ? Prisma.sql`AND "branchId" = ${branchId}` : Prisma.empty}
          GROUP BY DATE_TRUNC('month', "createdAt")
          ORDER BY month ASC
        `,
      prisma.member.count({
        where: {
          ...tenantFilter,
          ...(branchId ? { user: { branchId } } : {}),
          deletedAt: null,
          joinDate: { lt: sixMonthsAgo },
        },
      }),
      prisma.$queryRaw<Array<{ month: Date; count: bigint | number }>>`
          SELECT DATE_TRUNC('month', m."joinDate") AS month, COUNT(*)::bigint AS count
          FROM "members" m
          ${branchId ? Prisma.sql`JOIN "users" u ON u."id" = m."userId"` : Prisma.empty}
          WHERE m."deletedAt" IS NULL
            AND m."joinDate" >= ${sixMonthsAgo}
            ${role !== "SUPER_ADMIN" && user.tenantId ? Prisma.sql`AND m."tenantId" = ${user.tenantId}` : Prisma.empty}
            ${branchId ? Prisma.sql`AND u."branchId" = ${branchId}` : Prisma.empty}
          GROUP BY DATE_TRUNC('month', m."joinDate")
          ORDER BY month ASC
        `,
      prisma.subscription.groupBy({
        by: ["planId"],
        _count: { _all: true },
        where: { ...tenantFilter, ...branchFilter, status: "ACTIVE" },
      }),
      prisma.$queryRaw<Array<{ dow: number; count: bigint | number }>>`
          SELECT EXTRACT(DOW FROM "date")::int AS dow, COUNT(*)::bigint AS count
          FROM "attendance"
          WHERE "deletedAt" IS NULL
            AND "date" >= ${thirtyDaysAgo}
            ${role !== "SUPER_ADMIN" && user.tenantId ? Prisma.sql`AND "tenantId" = ${user.tenantId}` : Prisma.empty}
            ${branchId ? Prisma.sql`AND "branchId" = ${branchId}` : Prisma.empty}
          GROUP BY EXTRACT(DOW FROM "date")
        `,
      prisma.plan.findMany({
        where: tenantFilter,
        select: { id: true, name: true },
      }),
    ]);

    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const revMap = new Map<string, number>();
    for (const row of monthlyRevenueRows) {
      const d = new Date(row.month);
      revMap.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, Number(row.revenue || 0));
    }

    const joinMap = new Map<string, number>();
    for (const row of monthlyMemberJoins) {
      const d = new Date(row.month);
      joinMap.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, Number(row.count || 0));
    }

    let runningMembers = memberJoinsBefore;
    const revenueData = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
      runningMembers += joinMap.get(key) || 0;
      revenueData.push({
        month: months[d.getUTCMonth()],
        revenue: revMap.get(key) || 0,
        members: runningMembers,
      });
    }

    const colors = ["#F97316", "#0F172A", "#64748B", "#94A3B8"];
    const totalSubs = planDistribution.reduce((sum, pd) => sum + pd._count._all, 0);

    const categoryData = planDistribution.map((pd, index) => {
      const count = pd._count._all;
      const percentage = totalSubs > 0 ? Math.round((count / totalSubs) * 100) : 0;
      return {
        name: plans.find((p) => p.id === pd.planId)?.name || "Unknown",
        value: count,
        percentage,
        color: colors[index % colors.length],
      };
    });

    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dowMap = new Map<number, number>(
      attendanceByDowRows.map((r) => [Number(r.dow), Number(r.count || 0)]),
    );
    const attendanceData = days.map((day, idx) => ({
      day,
      count: Math.round((dowMap.get(idx) || 0) / 4),
    }));

    return {
      success: true,
      data: {
        revenueData,
        categoryData,
        attendanceData,
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching chart data:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getDashboardActivity() {
  try {
    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
      "WORKER",
    ]);
    const { branchId } = await getBranchContext();
    const where: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }
    if (branchId) {
      where.user = { branchId };
    }

    const activities = await prisma.auditLog.findMany({
      where,
      take: 10,
      orderBy: { createdAt: "desc" },
      include: {
        user: {
          select: {
            firstName: true,
            lastName: true,
            avatar: true,
            role: true,
          },
        },
      },
    });

    return {
      success: true,
      data: activities.map((a) => ({
        id: a.id,
        user: `${a.user.firstName} ${a.user.lastName}`,
        action: a.action,
        entityType: a.entityType,
        time: a.createdAt.toISOString(),
        role: a.user.role,
      })),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getDashboardSchedules() {
  try {
    const now = new Date();
    const today = now.getDay();
    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
      "WORKER",
    ]);
    const { branchId } = await getBranchContext();
    const role = ctx.role;
    const user = ctx.user;
    const tenantFilter = role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {};
    const branchFilter = branchId ? { branchId } : {};

    const classes = await prisma.gymClass.findMany({
      where: {
        ...tenantFilter,
        ...branchFilter,
        isActive: true,
      },
      include: {
        trainer: {
          include: {
            user: {
              select: { firstName: true, lastName: true },
            },
          },
        },
        schedules: {
          where: { dayOfWeek: today },
          include: {
            _count: { select: { bookings: { where: { status: "CONFIRMED" } } } },
          },
        },
      },
      take: 100,
    });

    const scheduleItems = classes.flatMap((c) =>
      c.schedules.map((s) => {
        const [startHours, startMinutes] = s.startTime.split(":").map(Number);

        const startTime = new Date();
        startTime.setHours(startHours, startMinutes, 0, 0);
        const endTime = new Date(startTime.getTime() + c.duration * 60000);

        let status: "upcoming" | "ongoing" | "completed" = "upcoming";
        if (now > endTime) status = "completed";
        else if (now >= startTime && now <= endTime) status = "ongoing";

        return {
          id: `${c.id}-${s.id}`,
          time: s.startTime,
          title: c.name,
          type: "class",
          trainer: `${c.trainer.user.firstName} ${c.trainer.user.lastName}`,
          room: s.room,
          status,
          attendees: s._count.bookings,
          maxCapacity: c.maxCapacity,
        };
      }),
    );

    return {
      success: true,
      data: scheduleItems.sort((a, b) => a.time.localeCompare(b.time)),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getSuperAdminRevenueStats() {
  await ensureSuperAdmin();
  try {
    const now = new Date();
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const twelveMonthsAgo = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1));

    const [thisMonthAgg, monthlyRows, activeMembers, expiredThisMonth] = await Promise.all([
      prisma.payment.aggregate({
        _sum: { total: true },
        where: { status: "COMPLETED", deletedAt: null, createdAt: { gte: startOfMonth } },
      }),
      prisma.$queryRaw<Array<{ month: Date; revenue: string | number }>>`
        SELECT DATE_TRUNC('month', "createdAt") AS month, COALESCE(SUM("total"), 0) AS revenue
        FROM "payments"
        WHERE "status" = 'COMPLETED'
          AND "deletedAt" IS NULL
          AND "createdAt" >= ${twelveMonthsAgo}
        GROUP BY DATE_TRUNC('month', "createdAt")
        ORDER BY month ASC
      `,
      prisma.member.count({ where: { status: "ACTIVE", deletedAt: null } }),
      prisma.subscription.count({ where: { status: "EXPIRED", endDate: { gte: startOfMonth } } }),
    ]);

    const mrr = Number(thisMonthAgg._sum.total || 0);
    const arr = mrr * 12;

    let churnRate = 0;
    if (activeMembers + expiredThisMonth > 0) {
      churnRate = (expiredThisMonth / (activeMembers + expiredThisMonth)) * 100;
    }

    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const revMap = new Map<string, number>();
    for (const row of monthlyRows) {
      const d = new Date(row.month);
      revMap.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, Number(row.revenue || 0));
    }

    const sparklineData: number[] = [];
    const chartData: Array<{ name: string; revenue: number }> = [];

    for (let i = 11; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const rev = revMap.get(`${d.getUTCFullYear()}-${d.getUTCMonth()}`) || 0;
      sparklineData.push(rev);
      chartData.push({ name: months[d.getUTCMonth()], revenue: rev });
    }

    return {
      success: true,
      data: {
        mrr,
        arr,
        churnRate: Number(churnRate.toFixed(1)),
        revenueSparkline: sparklineData,
        chartData,
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching super admin revenue stats:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
