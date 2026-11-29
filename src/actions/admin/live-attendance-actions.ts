"use server";

import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { subHours } from "date-fns";

export async function getLiveAttendanceData() {
  try {
    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
    ]);
    const { branchId } = await getBranchContext();
    const tenantFilter = ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {};
    const branchFilter = branchId ? { branchId } : {};

    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const oneHourAgo = subHours(now, 1);

    const [
      currentOccupancy,
      occupancyOneHourAgo,
      recentCheckins,
      totalUniqueToday,
      completedStays,
      hourlyCounts,
    ] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.attendance.count({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            checkIn: { lte: now },
            checkOut: null,
            deletedAt: null,
          },
        }),
        tx.attendance.count({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            checkIn: { lte: oneHourAgo },
            deletedAt: null,
            OR: [{ checkOut: null }, { checkOut: { gte: oneHourAgo } }],
          },
        }),
        tx.attendance.findMany({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            deletedAt: null,
          },
          take: 10,
          orderBy: { checkIn: "desc" },
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                avatar: true,
                email: true,
                member: {
                  select: {
                    status: true,
                    subscription: {
                      select: {
                        plan: {
                          select: { name: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        }),
        tx.attendance.count({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            deletedAt: null,
          },
        }),
        tx.attendance.findMany({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            checkOut: { not: null },
            deletedAt: null,
          },
          select: { checkIn: true, checkOut: true },
          take: 200,
        }),
        tx.attendance.findMany({
          where: {
            ...tenantFilter,
            ...branchFilter,
            date: todayStart,
            deletedAt: null,
          },
          select: { checkIn: true },
          take: 500,
        }),
      ]),
    );

    // Real average stay duration from completed visits today
    let averageStayMinutes = 0;
    if (completedStays.length > 0) {
      const totalMins = completedStays.reduce((sum, a) => {
        const diffMs = (a.checkOut?.getTime() || a.checkIn.getTime()) - a.checkIn.getTime();
        return sum + Math.max(0, Math.round(diffMs / 60000));
      }, 0);
      averageStayMinutes = Math.round(totalMins / completedStays.length);
    }

    // Real top hour and peak occupancy count
    const hourBuckets = new Map<number, number>();
    for (const a of hourlyCounts) {
      const hr = a.checkIn.getHours();
      hourBuckets.set(hr, (hourBuckets.get(hr) || 0) + 1);
    }
    let topHourNum = now.getHours();
    let maxBucket = 0;
    for (const [hr, cnt] of hourBuckets.entries()) {
      if (cnt > maxBucket) {
        maxBucket = cnt;
        topHourNum = hr;
      }
    }
    const topHour = `${String(topHourNum).padStart(2, "0")}:00`;
    const peakToday = Math.max(currentOccupancy, maxBucket);

    return {
      success: true,
      data: {
        live: {
          current: currentOccupancy,
          capacity: 100,
          lastHour: occupancyOneHourAgo,
          peakToday,
        },
        stats: {
          totalUniqueToday,
          averageStayMinutes,
          topHour,
        },
        recentCheckins: recentCheckins.map((a) => ({
          id: a.id,
          name: `${a.user?.firstName || ""} ${a.user?.lastName || ""}`.trim() || "Member",
          avatar: a.user?.avatar,
          email: a.user?.email,
          time: a.checkIn.toISOString(),
          plan: a.user?.member?.subscription?.plan?.name || "No Plan",
          status: a.user?.member?.status || "INACTIVE",
          mode: a.mode,
        })),
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching live attendance data:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) || "Failed to fetch live data",
    };
  }
}
