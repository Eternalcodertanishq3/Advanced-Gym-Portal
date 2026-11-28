"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

const TRAINER_ACCESS_ROLES = new Set(["SUPER_ADMIN", "ADMIN", "MANAGER", "TRAINER"]);

async function verifyTrainerScope(
  sessionUser: { id: string; role: string; tenantId?: string | null },
  trainerId: string,
) {
  const trainer = await prisma.trainer.findUnique({
    where: { id: trainerId },
    include: { user: { select: { id: true, tenantId: true } } },
  });
  if (!trainer) return { ok: false as const, error: "Trainer not found" };

  if (
    sessionUser.role !== "SUPER_ADMIN" &&
    sessionUser.tenantId &&
    trainer.user.tenantId &&
    trainer.user.tenantId !== sessionUser.tenantId
  ) {
    return { ok: false as const, error: "Forbidden: Cross-tenant access denied" };
  }

  if (sessionUser.role === "TRAINER" && trainer.userId !== sessionUser.id) {
    return { ok: false as const, error: "Forbidden: Cannot access another trainer's data" };
  }

  return { ok: true as const, trainer };
}

export async function getTrainerDashboardStats(trainerId: string) {
  const session = await auth();
  if (!session?.user?.id || !TRAINER_ACCESS_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const scope = await verifyTrainerScope(session.user, trainerId);
    if (!scope.ok) return { success: false, error: scope.error };

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      myMembers,
      upcomingSessionsCount,
      completedSessions,
      activeClasses,
      sessionsRaw,
      ratingAggregate,
    ] = await Promise.all([
      prisma.member.count({ where: { trainerId, status: "ACTIVE" } }),
      prisma.pTSession.count({
        where: {
          trainerId,
          status: "SCHEDULED",
          date: { gte: new Date() },
        },
      }),
      prisma.pTSession.count({
        where: {
          trainerId,
          status: "COMPLETED",
          date: { gte: new Date(today.getFullYear(), today.getMonth(), 1) },
        },
      }),
      prisma.gymClass.count({ where: { trainerId, isActive: true } }),
      prisma.pTSession.findMany({
        where: { trainerId, date: { gte: today } },
        take: 5,
        orderBy: { date: "asc" },
        include: {
          member: { include: { user: true } },
        },
      }),
      prisma.pTSession.aggregate({
        where: {
          trainerId,
          status: "COMPLETED",
          rating: { not: null },
        },
        _avg: { rating: true },
        _count: { rating: true },
      }),
    ]);

    const schedule = sessionsRaw.map((s) => ({
      id: s.id,
      time: s.date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
      client: `${s.member.user?.firstName || "Member"} ${s.member.user?.lastName || ""}`.trim(),
      type: "Personal Training",
      status: s.status.toLowerCase(),
    }));

    const rating = ratingAggregate._avg.rating ? Number(ratingAggregate._avg.rating.toFixed(1)) : 0;

    return {
      success: true,
      data: serializeData({
        myMembers,
        upcomingSessions: upcomingSessionsCount,
        completedSessions,
        activeClasses,
        rating,
        schedule,
      }),
    };
  } catch (error: unknown) {
    console.error("Error fetching trainer stats:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch stats",
    };
  }
}

export async function getTrainers() {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:trainers")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.user = { tenantId: session.user.tenantId };
    }

    const trainers = await prisma.trainer.findMany({
      where,
      include: {
        user: true,
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return { success: true, data: serializeData(trainers) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getTrainerMembers(trainerId: string) {
  const session = await auth();
  if (!session?.user?.id || !TRAINER_ACCESS_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const scope = await verifyTrainerScope(session.user, trainerId);
    if (!scope.ok) return { success: false, error: scope.error };

    const members = await prisma.member.findMany({
      where: { trainerId },
      include: {
        user: true,
        subscription: {
          include: {
            plan: true,
          },
        },
        workoutPlans: {
          take: 1,
          orderBy: { createdAt: "desc" },
        },
        dietPlans: {
          take: 1,
          orderBy: { createdAt: "desc" },
        },
      },
      orderBy: { joinDate: "desc" },
      take: 100,
    });

    return { success: true, data: serializeData(members) };
  } catch (error: unknown) {
    console.error("Error fetching trainer members:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Clones a template workout plan (with its exercises) and assigns the copy to a member.
 */
export async function assignWorkoutPlan(memberId: string, planId: string) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:workout")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const [member, sourcePlan] = await Promise.all([
      prisma.member.findUnique({
        where: { id: memberId },
        include: { user: { select: { id: true, tenantId: true } } },
      }),
      prisma.workoutPlan.findUnique({
        where: { id: planId },
        include: { exercises: true },
      }),
    ]);

    if (!member) return { success: false, error: "Member not found" };
    if (!sourcePlan) return { success: false, error: "Workout plan not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      ((member.user.tenantId && member.user.tenantId !== session.user.tenantId) ||
        (sourcePlan.tenantId && sourcePlan.tenantId !== session.user.tenantId))
    ) {
      return { success: false, error: "Forbidden: Cross-tenant assignment denied" };
    }

    const assignedPlan = await prisma.workoutPlan.create({
      data: {
        name: sourcePlan.name,
        description: sourcePlan.description,
        difficulty: sourcePlan.difficulty,
        estimatedDuration: sourcePlan.estimatedDuration,
        targetMuscleGroups: sourcePlan.targetMuscleGroups,
        isTemplate: false,
        trainerId: sourcePlan.trainerId,
        memberId: member.id,
        tenantId: sourcePlan.tenantId ?? session.user.tenantId ?? null,
        exercises: {
          create: sourcePlan.exercises.map((ex) => ({
            name: ex.name,
            muscleGroup: ex.muscleGroup,
            sets: ex.sets,
            reps: ex.reps,
            weight: ex.weight,
            duration: ex.duration,
            rest: ex.rest,
            notes: ex.notes,
            videoUrl: ex.videoUrl,
            sortOrder: ex.sortOrder,
          })),
        },
      },
    });

    await triggerRealtimeEvent(`private-user-${member.user.id}`, "notification", {
      id: `workout-${assignedPlan.id}`,
      title: "New Workout Plan Assigned",
      body: `Your trainer assigned "${assignedPlan.name}" to your schedule.`,
      type: "WORKOUT_ASSIGNED",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/my-members");
    revalidatePath("/member/workout");
    return { success: true, data: serializeData(assignedPlan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Clones a template diet plan (with its meals) and assigns the copy to a member.
 */
export async function assignDietPlan(memberId: string, planId: string) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:diet")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const [member, sourcePlan] = await Promise.all([
      prisma.member.findUnique({
        where: { id: memberId },
        include: { user: { select: { id: true, tenantId: true } } },
      }),
      prisma.dietPlan.findUnique({
        where: { id: planId },
        include: { meals: true },
      }),
    ]);

    if (!member) return { success: false, error: "Member not found" };
    if (!sourcePlan) return { success: false, error: "Diet plan not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      ((member.user.tenantId && member.user.tenantId !== session.user.tenantId) ||
        (sourcePlan.tenantId && sourcePlan.tenantId !== session.user.tenantId))
    ) {
      return { success: false, error: "Forbidden: Cross-tenant assignment denied" };
    }

    const assignedPlan = await prisma.dietPlan.create({
      data: {
        name: sourcePlan.name,
        description: sourcePlan.description,
        type: sourcePlan.type,
        totalCalories: sourcePlan.totalCalories,
        isTemplate: false,
        trainerId: sourcePlan.trainerId,
        memberId: member.id,
        tenantId: sourcePlan.tenantId ?? session.user.tenantId ?? null,
        meals: {
          create: sourcePlan.meals.map((m) => ({
            name: m.name,
            time: m.time,
            items: m.items,
            calories: m.calories,
            protein: m.protein,
            carbs: m.carbs,
            fats: m.fats,
            fiber: m.fiber,
            notes: m.notes,
            sortOrder: m.sortOrder,
          })),
        },
      },
    });

    await triggerRealtimeEvent(`private-user-${member.user.id}`, "notification", {
      id: `diet-${assignedPlan.id}`,
      title: "New Diet Plan Assigned",
      body: `Your trainer assigned "${assignedPlan.name}" to your nutrition plan.`,
      type: "DIET_ASSIGNED",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/my-members");
    revalidatePath("/member/nutrition");
    return { success: true, data: serializeData(assignedPlan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getMemberProfileForTrainer(memberId: string) {
  const session = await auth();
  if (!session?.user?.id || !TRAINER_ACCESS_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: {
        user: true,
        subscription: {
          include: {
            plan: true,
          },
        },
        workoutPlans: {
          orderBy: { createdAt: "desc" },
          include: { exercises: true },
          take: 20,
        },
        dietPlans: {
          orderBy: { createdAt: "desc" },
          include: { meals: true },
          take: 20,
        },
        progress: {
          orderBy: { createdAt: "desc" },
          take: 20,
        },
        progressPhotos: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
        goals: {
          orderBy: { deadline: "asc" },
          take: 20,
        },
      },
    });

    if (!member) return { success: false, error: "Member not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      member.user.tenantId &&
      member.user.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    if (session.user.role === "TRAINER") {
      const trainer = await prisma.trainer.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });
      if (!trainer || member.trainerId !== trainer.id) {
        return { success: false, error: "Forbidden: Member is not assigned to you" };
      }
    }

    return { success: true, data: serializeData(member) };
  } catch (error: unknown) {
    console.error("Error fetching member profile:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Schedules a new PT session for a member with time-slot overlap validation.
 */
export async function schedulePTSession(data: {
  memberId: string;
  trainerId: string;
  date: Date;
  startTime: string;
  endTime: string;
  notes?: string;
}) {
  const session = await auth();
  if (!session?.user?.id || !TRAINER_ACCESS_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const scope = await verifyTrainerScope(session.user, data.trainerId);
    if (!scope.ok) return { success: false, error: scope.error };

    const member = await prisma.member.findUnique({
      where: { id: data.memberId },
      include: { user: { select: { id: true, tenantId: true } } },
    });
    if (!member) return { success: false, error: "Member not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      member.user.tenantId &&
      member.user.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant scheduling denied" };
    }

    if (data.startTime >= data.endTime) {
      return { success: false, error: "End time must be after start time" };
    }

    const sessionDate = new Date(data.date);
    const dayStart = new Date(
      Date.UTC(sessionDate.getUTCFullYear(), sessionDate.getUTCMonth(), sessionDate.getUTCDate()),
    );
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    const ptSession = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM trainers WHERE id = ${data.trainerId} FOR UPDATE`;

      const conflict = await tx.pTSession.findFirst({
        where: {
          trainerId: data.trainerId,
          status: "SCHEDULED",
          date: { gte: dayStart, lt: dayEnd },
          startTime: { lt: data.endTime },
          endTime: { gt: data.startTime },
        },
      });

      if (conflict) {
        throw new Error("Trainer already has a scheduled PT session overlapping this time slot.");
      }

      return tx.pTSession.create({
        data: {
          memberId: data.memberId,
          trainerId: data.trainerId,
          date: sessionDate,
          startTime: data.startTime,
          endTime: data.endTime,
          notes: data.notes,
          status: "SCHEDULED",
          tenantId: session.user.tenantId || member.user.tenantId || null,
        },
      });
    });

    await triggerRealtimeEvent(`private-user-${member.user.id}`, "notification", {
      id: `pt-${ptSession.id}`,
      title: "Personal Training Session Scheduled",
      body: `Session booked for ${sessionDate.toLocaleDateString()} at ${data.startTime}.`,
      type: "CLASS_REMINDER",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/sessions");
    revalidatePath("/trainer");
    return { success: true, data: serializeData(ptSession) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getTrainerById(id: string) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:trainers")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const scope = await verifyTrainerScope(session.user, id);
    if (!scope.ok) return { success: false, error: scope.error };

    const trainer = await prisma.trainer.findUnique({
      where: { id },
      include: {
        user: true,
        _count: {
          select: { members: true },
        },
      },
    });

    if (!trainer) return { success: false, error: "Trainer not found" };
    return { success: true, data: serializeData(trainer) };
  } catch (error: unknown) {
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch trainer",
    };
  }
}

/**
 * Updates the status of a PT session (e.g., mark as COMPLETED).
 */
export async function updateSessionStatus(sessionId: string, status: string, feedback?: string) {
  const session = await auth();
  if (!session?.user?.id || !TRAINER_ACCESS_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const existing = await prisma.pTSession.findUnique({
      where: { id: sessionId },
      include: {
        trainer: { select: { userId: true } },
        member: { include: { user: { select: { id: true } } } },
      },
    });
    if (!existing) return { success: false, error: "PT session not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      existing.tenantId &&
      existing.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    if (session.user.role === "TRAINER" && existing.trainer.userId !== session.user.id) {
      return { success: false, error: "Forbidden: Not your PT session" };
    }

    const updated = await prisma.pTSession.update({
      where: { id: sessionId },
      data: {
        status,
        feedback,
      },
    });

    await triggerRealtimeEvent(`private-user-${existing.member.user.id}`, "notification", {
      id: `pt-status-${updated.id}-${status}`,
      title: `PT Session ${status}`,
      body: feedback || `Your personal training session status is now ${status}.`,
      type: "SYSTEM",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/sessions");
    revalidatePath("/trainer");
    return { success: true, data: serializeData(updated) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Creates a new trainer user and profile.
 */
export async function createTrainer(data: any) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:trainers")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const bcrypt = require("bcryptjs");
    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );
    const tenantId = session.user.tenantId;
    const { withTenantRLS } = await import("@/lib/rls");

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const user = await tx.user.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          phone: data.phone,
          password: hashedPassword,
          role: "TRAINER",
          status: "ACTIVE",
          passwordResetRequired: true,
          tenantId: tenantId || null,
          branchId: session.user.branchId || null,
        },
      });

      const trainer = await tx.trainer.create({
        data: {
          userId: user.id,
          specialization: Array.isArray(data.specialization)
            ? data.specialization
            : data.specialization
              ? [data.specialization]
              : [],
          experience: Number(data.experience || 0),
          salary: data.salary,
          isActive: true,
        },
      });

      return trainer;
    });

    revalidatePath("/admin/trainers");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error creating trainer:", error);
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { success: false, error: "Email or phone number already exists." };
    }
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) || "Failed to onboard trainer",
    };
  }
}

/**
 * Updates an existing trainer's details.
 */
export async function updateTrainer(id: string, data: any) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:trainers")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const scope = await verifyTrainerScope(session.user, id);
    if (!scope.ok) return { success: false, error: scope.error };

    const tenantId = session.user.tenantId;
    const { withTenantRLS } = await import("@/lib/rls");

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const trainer = await tx.trainer.update({
        where: { id },
        data: {
          specialization: Array.isArray(data.specialization)
            ? data.specialization
            : data.specialization
              ? [data.specialization]
              : [],
          experience: Number(data.experience || 0),
          salary: data.salary,
          isActive: data.isActive,
          user: {
            update: {
              firstName: data.firstName,
              lastName: data.lastName,
              email: data.email,
              phone: data.phone,
            },
          },
        },
        include: { user: true },
      });
      return trainer;
    });

    revalidatePath("/admin/trainers");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error updating trainer:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to update trainer",
    };
  }
}
