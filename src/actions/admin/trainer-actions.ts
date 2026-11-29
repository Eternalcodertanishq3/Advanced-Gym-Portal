"use server";

import { requireActionContext, type ActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { SECURITY } from "@/lib/constants";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";
import bcrypt from "bcryptjs";

const SAFE_USER_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  avatar: true,
  role: true,
  status: true,
  branchId: true,
  tenantId: true,
} as const;

const TRAINER_ACCESS_ROLES = ["SUPER_ADMIN", "ADMIN", "MANAGER", "TRAINER"] as const;
const ALLOWED_PT_STATUSES = new Set(["SCHEDULED", "COMPLETED", "CANCELLED", "NO_SHOW"]);

async function verifyTrainerScope(ctx: ActionContext, trainerId: string, tx: any) {
  const trainer = await tx.trainer.findUnique({
    where: { id: trainerId },
    include: { user: { select: { id: true, tenantId: true } } },
  });
  if (!trainer) return { ok: false as const, error: "Trainer not found" };

  if (
    ctx.role !== "SUPER_ADMIN" &&
    trainer.tenantId !== ctx.tenantId &&
    trainer.user.tenantId !== ctx.tenantId
  ) {
    return { ok: false as const, error: "Forbidden: Cross-tenant access denied" };
  }

  if (ctx.role === "TRAINER" && trainer.userId !== ctx.userId) {
    return { ok: false as const, error: "Forbidden: Cannot access another trainer's data" };
  }

  return { ok: true as const, trainer };
}

export async function getTrainerDashboardStats(trainerId: string) {
  try {
    const ctx = await requireActionContext([...TRAINER_ACCESS_ROLES]);

    const data = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const scope = await verifyTrainerScope(ctx, trainerId, tx);
      if (!scope.ok) return { error: scope.error as string };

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
        tx.member.count({ where: { trainerId, status: "ACTIVE" } }),
        tx.pTSession.count({
          where: {
            trainerId,
            status: "SCHEDULED",
            date: { gte: new Date() },
          },
        }),
        tx.pTSession.count({
          where: {
            trainerId,
            status: "COMPLETED",
            date: { gte: new Date(today.getFullYear(), today.getMonth(), 1) },
          },
        }),
        tx.gymClass.count({ where: { trainerId, isActive: true } }),
        tx.pTSession.findMany({
          where: { trainerId, date: { gte: today } },
          take: 5,
          orderBy: { date: "asc" },
          include: {
            member: { include: { user: { select: { firstName: true, lastName: true } } } },
          },
        }),
        tx.pTSession.aggregate({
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

      const rating = ratingAggregate._avg.rating
        ? Number(ratingAggregate._avg.rating.toFixed(1))
        : 0;

      return {
        myMembers,
        upcomingSessions: upcomingSessionsCount,
        completedSessions,
        activeClasses,
        rating,
        schedule,
      };
    });

    if ("error" in data) return { success: false, error: data.error };
    return { success: true, data: serializeData(data) };
  } catch (error: unknown) {
    console.error("Error fetching trainer stats:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch stats",
    };
  }
}

export async function getTrainers() {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:trainers")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.user = { tenantId: ctx.tenantId! };
    }

    const trainers = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.trainer.findMany({
        where,
        include: {
          user: { select: SAFE_USER_SELECT },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
    return { success: true, data: serializeData(trainers) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getTrainerMembers(trainerId: string) {
  try {
    const ctx = await requireActionContext([...TRAINER_ACCESS_ROLES]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const scope = await verifyTrainerScope(ctx, trainerId, tx);
      if (!scope.ok) return { error: scope.error as string };

      const members = await tx.member.findMany({
        where: {
          trainerId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        include: {
          user: { select: SAFE_USER_SELECT },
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

      return { members };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };
    return { success: true, data: serializeData(outcome.members) };
  } catch (error: unknown) {
    console.error("Error fetching trainer members:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Clones a template workout plan (with its exercises) and assigns the copy to a member.
 */
export async function assignWorkoutPlan(memberId: string, planId: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:workout")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const [member, sourcePlan] = await Promise.all([
        tx.member.findUnique({
          where: { id: memberId },
          include: { user: { select: { id: true, tenantId: true } } },
        }),
        tx.workoutPlan.findUnique({
          where: { id: planId },
          include: { exercises: true },
        }),
      ]);

      if (!member) return { error: "Member not found" as const };
      if (!sourcePlan) return { error: "Workout plan not found" as const };

      if (
        ctx.role !== "SUPER_ADMIN" &&
        ((member.tenantId !== ctx.tenantId && member.user.tenantId !== ctx.tenantId) ||
          sourcePlan.tenantId !== ctx.tenantId)
      ) {
        return { error: "Forbidden: Cross-tenant assignment denied" as const };
      }

      if (ctx.role === "TRAINER") {
        const callerTrainer = await tx.trainer.findUnique({
          where: { userId: ctx.userId },
          select: { id: true },
        });
        if (!callerTrainer || member.trainerId !== callerTrainer.id) {
          return { error: "Forbidden: Member is not assigned to you" as const };
        }
      }

      const effectiveTenantId = member.tenantId || member.user.tenantId || ctx.tenantId || null;

      const assignedPlan = await tx.workoutPlan.create({
        data: {
          name: sourcePlan.name,
          description: sourcePlan.description,
          difficulty: sourcePlan.difficulty,
          estimatedDuration: sourcePlan.estimatedDuration,
          targetMuscleGroups: sourcePlan.targetMuscleGroups,
          isTemplate: false,
          trainerId: sourcePlan.trainerId,
          memberId: member.id,
          tenantId: effectiveTenantId,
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
              tenantId: effectiveTenantId,
            })),
          },
        },
      });

      return { assignedPlan, memberUserId: member.user.id };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${outcome.memberUserId}`, "notification", {
      id: `workout-${outcome.assignedPlan.id}`,
      title: "New Workout Plan Assigned",
      body: `Your trainer assigned "${outcome.assignedPlan.name}" to your schedule.`,
      type: "WORKOUT_ASSIGNED",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/my-members");
    revalidatePath("/member/workout");
    return { success: true, data: serializeData(outcome.assignedPlan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Clones a template diet plan (with its meals) and assigns the copy to a member.
 */
export async function assignDietPlan(memberId: string, planId: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:diet")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const [member, sourcePlan] = await Promise.all([
        tx.member.findUnique({
          where: { id: memberId },
          include: { user: { select: { id: true, tenantId: true } } },
        }),
        tx.dietPlan.findUnique({
          where: { id: planId },
          include: { meals: true },
        }),
      ]);

      if (!member) return { error: "Member not found" as const };
      if (!sourcePlan) return { error: "Diet plan not found" as const };

      if (
        ctx.role !== "SUPER_ADMIN" &&
        ((member.tenantId !== ctx.tenantId && member.user.tenantId !== ctx.tenantId) ||
          sourcePlan.tenantId !== ctx.tenantId)
      ) {
        return { error: "Forbidden: Cross-tenant assignment denied" as const };
      }

      if (ctx.role === "TRAINER") {
        const callerTrainer = await tx.trainer.findUnique({
          where: { userId: ctx.userId },
          select: { id: true },
        });
        if (!callerTrainer || member.trainerId !== callerTrainer.id) {
          return { error: "Forbidden: Member is not assigned to you" as const };
        }
      }

      const effectiveTenantId = member.tenantId || member.user.tenantId || ctx.tenantId || null;

      const assignedPlan = await tx.dietPlan.create({
        data: {
          name: sourcePlan.name,
          description: sourcePlan.description,
          type: sourcePlan.type,
          totalCalories: sourcePlan.totalCalories,
          isTemplate: false,
          trainerId: sourcePlan.trainerId,
          memberId: member.id,
          tenantId: effectiveTenantId,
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
              tenantId: effectiveTenantId,
            })),
          },
        },
      });

      return { assignedPlan, memberUserId: member.user.id };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${outcome.memberUserId}`, "notification", {
      id: `diet-${outcome.assignedPlan.id}`,
      title: "New Diet Plan Assigned",
      body: `Your trainer assigned "${outcome.assignedPlan.name}" to your nutrition plan.`,
      type: "DIET_ASSIGNED",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/my-members");
    revalidatePath("/member/nutrition");
    return { success: true, data: serializeData(outcome.assignedPlan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getMemberProfileForTrainer(memberId: string) {
  try {
    const ctx = await requireActionContext([...TRAINER_ACCESS_ROLES]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findUnique({
        where: { id: memberId },
        include: {
          user: { select: SAFE_USER_SELECT },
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

      if (!member) return { error: "Member not found" as const };

      if (
        ctx.role !== "SUPER_ADMIN" &&
        member.tenantId !== ctx.tenantId &&
        member.user.tenantId !== ctx.tenantId
      ) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      if (ctx.role === "TRAINER") {
        const trainer = await tx.trainer.findUnique({
          where: { userId: ctx.userId },
          select: { id: true },
        });
        if (!trainer || member.trainerId !== trainer.id) {
          return { error: "Forbidden: Member is not assigned to you" as const };
        }
      }

      return { member };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };
    return { success: true, data: serializeData(outcome.member) };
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
  try {
    const ctx = await requireActionContext([...TRAINER_ACCESS_ROLES]);

    if (data.startTime >= data.endTime) {
      return { success: false, error: "End time must be after start time" };
    }

    const sessionDate = new Date(data.date);
    if (Number.isNaN(sessionDate.getTime())) {
      return { success: false, error: "Invalid session date" };
    }
    const dayStart = new Date(
      Date.UTC(sessionDate.getUTCFullYear(), sessionDate.getUTCMonth(), sessionDate.getUTCDate()),
    );
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const scope = await verifyTrainerScope(ctx, data.trainerId, tx);
      if (!scope.ok) return { error: scope.error as string };

      const member = await tx.member.findUnique({
        where: { id: data.memberId },
        include: { user: { select: { id: true, tenantId: true } } },
      });
      if (!member) return { error: "Member not found" as string };

      if (
        ctx.role !== "SUPER_ADMIN" &&
        member.tenantId !== ctx.tenantId &&
        member.user.tenantId !== ctx.tenantId
      ) {
        return { error: "Forbidden: Cross-tenant scheduling denied" as string };
      }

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

      const ptSession = await tx.pTSession.create({
        data: {
          memberId: data.memberId,
          trainerId: data.trainerId,
          date: sessionDate,
          startTime: data.startTime,
          endTime: data.endTime,
          notes: data.notes,
          status: "SCHEDULED",
          tenantId: ctx.tenantId || member.tenantId || member.user.tenantId || null,
        },
      });

      return { ptSession, memberUserId: member.user.id };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${outcome.memberUserId}`, "notification", {
      id: `pt-${outcome.ptSession.id}`,
      title: "Personal Training Session Scheduled",
      body: `Session booked for ${sessionDate.toLocaleDateString()} at ${data.startTime}.`,
      type: "CLASS_REMINDER",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/sessions");
    revalidatePath("/trainer");
    return { success: true, data: serializeData(outcome.ptSession) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getTrainerById(id: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:trainers")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const scope = await verifyTrainerScope(ctx, id, tx);
      if (!scope.ok) return { error: scope.error as string };

      const trainer = await tx.trainer.findUnique({
        where: { id },
        include: {
          user: { select: SAFE_USER_SELECT },
          _count: {
            select: { members: true },
          },
        },
      });
      if (!trainer) return { error: "Trainer not found" as string };
      return { trainer };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };
    return { success: true, data: serializeData(outcome.trainer) };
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
  try {
    if (!ALLOWED_PT_STATUSES.has(status)) {
      return { success: false, error: "Invalid PT session status" };
    }
    const ctx = await requireActionContext([...TRAINER_ACCESS_ROLES]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.pTSession.findUnique({
        where: { id: sessionId },
        include: {
          trainer: { select: { userId: true } },
          member: { include: { user: { select: { id: true } } } },
        },
      });
      if (!existing) return { error: "PT session not found" as const };

      if (ctx.role !== "SUPER_ADMIN" && existing.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      if (ctx.role === "TRAINER" && existing.trainer.userId !== ctx.userId) {
        return { error: "Forbidden: Not your PT session" as const };
      }

      const updated = await tx.pTSession.update({
        where: { id: sessionId },
        data: {
          status,
          feedback,
        },
      });

      return { updated, memberUserId: existing.member.user.id };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${outcome.memberUserId}`, "notification", {
      id: `pt-status-${outcome.updated.id}-${status}`,
      title: `PT Session ${status}`,
      body: feedback || `Your personal training session status is now ${status}.`,
      type: "SYSTEM",
      createdAt: new Date().toISOString(),
    });

    revalidatePath("/trainer/sessions");
    revalidatePath("/trainer");
    return { success: true, data: serializeData(outcome.updated) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Creates a new trainer user and profile.
 */
export async function createTrainer(data: any) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:trainers")) {
      return { success: false, error: "Unauthorized" };
    }

    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );
    const tenantId = ctx.tenantId;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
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
          branchId: ctx.branchId || null,
        },
        select: SAFE_USER_SELECT,
      });

      const trainer = await tx.trainer.create({
        data: {
          userId: user.id,
          tenantId: tenantId || null,
          specialization: Array.isArray(data.specialization)
            ? data.specialization
            : data.specialization
              ? [data.specialization]
              : [],
          experience: Number(data.experience || 0),
          salary: data.salary,
          isActive: true,
        },
        include: { user: { select: SAFE_USER_SELECT } },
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
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:trainers")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const scope = await verifyTrainerScope(ctx, id, tx);
      if (!scope.ok) return { error: scope.error as string };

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
        include: { user: { select: SAFE_USER_SELECT } },
      });
      return { trainer };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    revalidatePath("/admin/trainers");
    return { success: true, data: serializeData(outcome.trainer) };
  } catch (error: unknown) {
    console.error("Error updating trainer:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to update trainer",
    };
  }
}
