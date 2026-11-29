"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { z } from "zod";

const LogWorkoutSchema = z.object({
  workoutPlanId: z.string().trim().min(1, "Workout plan ID is required"),
  duration: z.number().finite().int().min(1, "Duration must be positive").max(1440),
  caloriesBurned: z.number().finite().int().min(0).max(10000).optional(),
  feeling: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(1000).optional(),
  completedExercises: z.array(z.any()).max(100),
});

/**
 * Fetches workout plans assigned to the authenticated member.
 */
export async function getMemberWorkouts() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const data = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });

      if (!member) return null;

      // Get plans specifically assigned to this member OR templates scoped to this tenant
      const plans = await tx.workoutPlan.findMany({
        where: {
          tenantId: ctx.tenantId!,
          OR: [{ memberId: member.id }, { isTemplate: true }],
        },
        include: {
          exercises: {
            orderBy: { sortOrder: "asc" },
          },
          trainer: {
            select: {
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
        orderBy: [{ memberId: "desc" }, { createdAt: "desc" }],
      });

      const recentLogs = await tx.workoutLog.findMany({
        where: { memberId: member.id, tenantId: ctx.tenantId! },
        take: 5,
        orderBy: { createdAt: "desc" },
        include: {
          workoutPlan: {
            select: { name: true },
          },
        },
      });

      return { plans, recentLogs };
    });

    if (!data) {
      return { success: false, error: "Member profile not found" };
    }

    return {
      success: true,
      data,
    };
  } catch (error) {
    console.error("Error fetching member workouts:", error);
    return { success: false, error: "Failed to load workout data" };
  }
}

/**
 * Logs a completed workout session after verifying plan ownership/tenant.
 */
export async function logWorkoutSession(data: {
  workoutPlanId: string;
  duration: number;
  caloriesBurned?: number;
  feeling?: any;
  notes?: string;
  completedExercises: any[];
}) {
  try {
    const parsed = LogWorkoutSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const ctx = await requireActionContext(["MEMBER"]);
    const input = parsed.data;

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return { error: "Member profile not found" as const };

      const workoutPlan = await tx.workoutPlan.findFirst({
        where: {
          id: input.workoutPlanId,
          tenantId: ctx.tenantId!,
          OR: [{ memberId: member.id }, { isTemplate: true }],
        },
        select: { id: true },
      });
      if (!workoutPlan) {
        return { error: "Forbidden: Workout plan not accessible." as const };
      }

      const log = await tx.workoutLog.create({
        data: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          workoutPlanId: workoutPlan.id,
          duration: input.duration,
          caloriesBurned: input.caloriesBurned,
          feeling: input.feeling as any,
          notes: input.notes,
          completedExercises: input.completedExercises,
        },
      });

      return { log };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    return { success: true, data: outcome.log };
  } catch (error) {
    console.error("Error logging workout:", error);
    return { success: false, error: "Failed to save workout log" };
  }
}
