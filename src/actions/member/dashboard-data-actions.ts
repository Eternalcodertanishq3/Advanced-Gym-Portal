"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";

export async function getMemberDashboardStats(userId: string) {
  try {
    const ctx = await requireActionContext();
    if (ctx.userId !== userId && ctx.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized" };
    }

    const payload = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: {
          userId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        include: {
          subscription: {
            include: { plan: true },
          },
          _count: {
            select: { attendance: true, classBookings: true },
          },
        },
      });

      if (!member) return null;

      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

      const [upcomingBookings, weeklyLogs, assignedPlans, recentAttendance] = await Promise.all([
        tx.classBooking.findMany({
          where: { memberId: member.id, status: "CONFIRMED" },
          take: 3,
          include: {
            schedule: {
              include: {
                class: {
                  include: {
                    trainer: {
                      include: {
                        user: { select: { firstName: true, lastName: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        }),
        tx.workoutLog.findMany({
          where: { memberId: member.id, createdAt: { gte: sevenDaysAgo } },
          orderBy: { createdAt: "asc" },
        }),
        tx.member.findUnique({
          where: { id: member.id },
          include: {
            workoutPlans: {
              where: { isTemplate: false },
              orderBy: { createdAt: "desc" },
              take: 1,
              include: { exercises: { orderBy: { sortOrder: "asc" } } },
            },
            dietPlans: {
              orderBy: { createdAt: "desc" },
              take: 1,
              include: { meals: { orderBy: { sortOrder: "asc" } } },
            },
          },
        }),
        tx.attendance.findMany({
          where: { memberId: member.id },
          orderBy: { date: "desc" },
          take: 30,
        }),
      ]);

      return { member, upcomingBookings, weeklyLogs, assignedPlans, recentAttendance };
    });

    if (!payload) return { success: false, error: "Member not found" };
    const { member, upcomingBookings, weeklyLogs, assignedPlans, recentAttendance } = payload;

    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const weeklyProgress = days.map((day, i) => {
      const date = new Date();
      date.setDate(date.getDate() - (6 - i));
      const log = weeklyLogs.find((l) => l.createdAt.toDateString() === date.toDateString());
      return {
        day,
        completed: !!log,
        calories: log?.caloriesBurned || 0,
      };
    });

    const upcomingClasses = upcomingBookings.map((b) => ({
      id: b.id,
      name: b.schedule.class.name,
      time: `${b.schedule.startTime}, ${days[b.schedule.dayOfWeek]}`,
      trainer: b.schedule.class.trainer.user?.firstName || "Trainer",
      booked: true,
    }));

    const activeWorkout = assignedPlans?.workoutPlans?.[0];
    const activeDiet = assignedPlans?.dietPlans?.[0];

    const todayWorkout = activeWorkout
      ? {
          name: activeWorkout.name,
          exercises: activeWorkout.exercises.length,
          estimatedTime: `${activeWorkout.estimatedDuration || 45} min`,
          completed: 0,
          total: activeWorkout.exercises.length,
          exerciseList: activeWorkout.exercises.map((e: any) => ({
            name: e.name,
            sets: `${e.sets} x ${e.reps}`,
            completed: false,
          })),
        }
      : null;

    const todayDiet = activeDiet
      ? {
          name: activeDiet.name,
          totalCalories: activeDiet.totalCalories,
          meals: activeDiet.meals.length,
          mealList: activeDiet.meals.map((m: any) => ({
            name: m.name,
            time: m.time,
            calories: m.calories,
          })),
        }
      : null;

    let streak = 0;
    if (recentAttendance.length > 0) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      let checkDate = new Date(recentAttendance[0].date);
      checkDate.setHours(0, 0, 0, 0);
      const diff = (today.getTime() - checkDate.getTime()) / (1000 * 60 * 60 * 24);
      if (diff <= 1) {
        streak = 1;
        for (let i = 1; i < recentAttendance.length; i++) {
          const nextDate = new Date(recentAttendance[i].date);
          nextDate.setHours(0, 0, 0, 0);
          const dayDiff = (checkDate.getTime() - nextDate.getTime()) / (1000 * 60 * 60 * 24);
          if (dayDiff === 1) {
            streak++;
            checkDate = nextDate;
          } else {
            break;
          }
        }
      }
    }

    return {
      success: true,
      data: {
        totalAttendance: member._count.attendance,
        totalClasses: member._count.classBookings,
        upcomingClassesCount: upcomingBookings.length,
        subscriptionStatus: member.subscription?.status || "INACTIVE",
        planName: member.subscription?.plan?.name || "No Plan",
        expiresAt: member.subscription?.endDate || null,
        streak,
        weeklyProgress,
        upcomingClasses,
        todayWorkout,
        todayDiet,
        attendanceSparkline: recentAttendance.reverse().map((_a) => 1), // Simple count for now, or use real data if available
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching member dashboard stats:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch stats",
    };
  }
}
