"use server";

import { requireActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

export async function getWorkoutPlans(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }

    const [plans, total] = await withTenantRLS(ctx.rlsScope, async (tx) => {
      if (ctx.role === "MEMBER") {
        const member = await tx.member.findFirst({
          where: { userId: ctx.userId, tenantId: ctx.tenantId! },
          select: { id: true },
        });
        whereClause.OR = [{ isTemplate: true }, ...(member ? [{ memberId: member.id }] : [])];
      }

      if (search) {
        whereClause.name = { contains: search, mode: "insensitive" };
      }

      return Promise.all([
        tx.workoutPlan.findMany({
          where: whereClause,
          include: {
            trainer: {
              include: { user: { select: { firstName: true, lastName: true } } },
            },
          },
          orderBy: { createdAt: "desc" },
          skip,
          take: safeLimit,
        }),
        tx.workoutPlan.count({ where: whereClause }),
      ]);
    });

    return {
      success: true,
      data: {
        plans,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      },
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createWorkoutPlan(data: {
  name: string;
  description?: string;
  trainerId?: string;
  memberId?: string;
  difficulty?: string;
  estimatedDuration?: number;
}) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:workout")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      let resolvedTrainerId = data.trainerId;
      if (!resolvedTrainerId) {
        const trainer = await tx.trainer.findFirst({
          where: {
            userId: ctx.userId,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
          },
          select: { id: true },
        });
        resolvedTrainerId = trainer?.id;
      } else if (ctx.role !== "SUPER_ADMIN") {
        const trainer = await tx.trainer.findFirst({
          where: { id: resolvedTrainerId, tenantId: ctx.tenantId! },
          select: { id: true },
        });
        if (!trainer) return { error: "Trainer not found in this gym" as const };
      }

      if (data.memberId && ctx.role !== "SUPER_ADMIN") {
        const member = await tx.member.findFirst({
          where: { id: data.memberId, tenantId: ctx.tenantId!, deletedAt: null },
          select: { id: true },
        });
        if (!member) return { error: "Member not found in this gym" as const };
      }

      const plan = await tx.workoutPlan.create({
        data: {
          name: data.name,
          description: data.description,
          trainerId: resolvedTrainerId || null,
          memberId: data.memberId || null,
          isTemplate: !data.memberId,
          difficulty: (data.difficulty as any) || "BEGINNER",
          estimatedDuration: data.estimatedDuration ? Number(data.estimatedDuration) : undefined,
          tenantId: ctx.tenantId,
        },
      });
      return { plan };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    revalidatePath("/trainer/workouts");
    return { success: true, data: outcome.plan };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getWorkoutTemplates() {
  try {
    const ctx = await requireActionContext();
    const where: any = { isTemplate: true };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const templates = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.workoutPlan.findMany({
        where,
        include: { exercises: true },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
    return { success: true, data: templates };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
