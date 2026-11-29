"use server";

import { requireActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";

export async function getDietPlans(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:diet")) {
      return { success: false, error: "Unauthorized" };
    }

    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [plans, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.dietPlan.findMany({
          where: whereClause,
          include: {
            trainer: {
              include: { user: { select: { firstName: true, lastName: true } } },
            },
            meals: true,
          },
          orderBy: { createdAt: "desc" },
          skip,
          take: safeLimit,
        }),
        tx.dietPlan.count({ where: whereClause }),
      ]),
    );

    return {
      success: true,
      data: serializeData({
        plans,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      }),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getDietTemplates() {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:diet")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = { isTemplate: true };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const templates = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.dietPlan.findMany({
        where,
        include: { meals: true },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
    return { success: true, data: serializeData(templates) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createDietPlan(data: {
  name: string;
  description?: string;
  trainerId: string;
  memberId?: string;
  type: any;
}) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:diet")) {
      return { success: false, error: "Unauthorized" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const trainer = await tx.trainer.findFirst({
        where: {
          id: data.trainerId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        select: { id: true },
      });
      if (!trainer) return { error: "Trainer not found in this gym" as const };

      if (data.memberId) {
        const member = await tx.member.findFirst({
          where: {
            id: data.memberId,
            deletedAt: null,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
          },
          select: { id: true },
        });
        if (!member) return { error: "Member not found in this gym" as const };
      }

      const plan = await tx.dietPlan.create({
        data: {
          name: data.name,
          description: data.description,
          trainerId: trainer.id,
          memberId: data.memberId,
          type: data.type,
          isTemplate: !data.memberId,
          tenantId: ctx.tenantId,
        },
      });
      return { plan };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    revalidatePath("/trainer/diet");
    return { success: true, data: serializeData(outcome.plan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
