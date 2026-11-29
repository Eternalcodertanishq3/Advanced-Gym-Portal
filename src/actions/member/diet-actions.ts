"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { z } from "zod";

const LogWaterSchema = z.number().finite().int().min(1, "Water amount must be positive").max(10000);

const LogMealSchema = z.object({
  name: z.string().trim().min(1, "Meal name is required").max(120),
  calories: z.number().finite().min(0).max(10000),
  protein: z.number().finite().min(0).max(1000).optional(),
  carbs: z.number().finite().min(0).max(1000).optional(),
  fats: z.number().finite().min(0).max(1000).optional(),
  dietPlanId: z.string().trim().min(1).optional(),
  mealId: z.string().trim().min(1).optional(),
});

/**
 * Fetches diet plans assigned to the authenticated member.
 */
export async function getMemberDiets() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const plans = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      return tx.dietPlan.findMany({
        where: {
          tenantId: ctx.tenantId!,
          OR: [{ memberId: member.id }, { isTemplate: true }],
        },
        include: {
          meals: {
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
    });

    if (!plans) {
      return { success: false, error: "Member profile not found" };
    }

    return { success: true, data: plans };
  } catch (error) {
    console.error("Error fetching member diets:", error);
    return { success: false, error: "Failed to load nutrition data" };
  }
}

/**
 * Logs water intake for the member.
 */
export async function logWater(amount: number) {
  try {
    const parsedAmount = LogWaterSchema.safeParse(amount);
    if (!parsedAmount.success) {
      return { success: false, error: parsedAmount.error.issues[0].message };
    }

    const ctx = await requireActionContext(["MEMBER"]);

    const newLog = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      return tx.waterLog.create({
        data: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          amount: parsedAmount.data,
          date: new Date(),
        },
      });
    });

    if (!newLog) return { success: false, error: "Member not found" };

    return { success: true, data: newLog };
  } catch (error) {
    console.error("Error logging water:", error);
    return { success: false, error: "Failed to log water" };
  }
}

/**
 * Fetches hydration and nutrition stats for today.
 */
export async function getNutritionStats() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const stats = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const [waterLogs, mealLogs, recipesCount] = await Promise.all([
        tx.waterLog.findMany({
          where: {
            memberId: member.id,
            tenantId: ctx.tenantId!,
            date: { gte: today },
          },
          orderBy: { date: "desc" },
        }),
        tx.dietLog.findMany({
          where: {
            memberId: member.id,
            tenantId: ctx.tenantId!,
            createdAt: { gte: today },
          },
          include: {
            dietPlan: {
              include: {
                meals: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
        tx.recipe.count({
          where: {
            isPublic: true,
            OR: [{ tenantId: ctx.tenantId! }, { tenantId: null }],
          },
        }),
      ]);

      const totalWater = waterLogs.reduce(
        (sum: number, log: { amount: number }) => sum + log.amount,
        0,
      );

      return {
        todayWater: totalWater,
        waterGoal: 3500,
        recipesCount,
        waterLogs,
        mealLogs: mealLogs.map((log: any) => {
          const meal = log.dietPlan?.meals?.find((m: any) => m.id === log.mealId);
          return {
            id: log.id,
            name: meal?.name || "Custom Meal",
            calories: log.actualCalories || meal?.calories || 0,
            createdAt: log.createdAt,
          };
        }),
      };
    });

    if (!stats) return { success: false, error: "Member not found" };

    return { success: true, data: stats };
  } catch (error) {
    console.error("Error fetching nutrition stats:", error);
    return { success: false, error: "Failed to load stats" };
  }
}

/**
 * Logs a meal consumption with strict plan & meal ownership/tenant verification.
 */
export async function logMeal(data: {
  name: string;
  calories: number;
  protein?: number;
  carbs?: number;
  fats?: number;
  dietPlanId?: string;
  mealId?: string;
}) {
  try {
    const parsed = LogMealSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const ctx = await requireActionContext(["MEMBER"]);
    const input = parsed.data;

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          dietPlans: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { id: true },
          },
        },
      });

      if (!member) return { error: "Member not found" as const };

      const activePlanId = input.dietPlanId || member.dietPlans?.[0]?.id;
      if (!activePlanId) {
        return { error: "No active diet plan found to log against." as const };
      }

      // Verify dietPlan belongs to this member or is a template of this member's tenant
      const dietPlan = await tx.dietPlan.findFirst({
        where: {
          id: activePlanId,
          tenantId: ctx.tenantId!,
          OR: [{ memberId: member.id }, { isTemplate: true }],
        },
        select: { id: true, memberId: true, tenantId: true },
      });

      if (!dietPlan) {
        return { error: "Forbidden: Diet plan not accessible." as const };
      }

      let targetMealId = input.mealId;
      if (targetMealId) {
        const existingMeal = await tx.meal.findFirst({
          where: {
            id: targetMealId,
            dietPlanId: dietPlan.id,
          },
          select: { id: true },
        });
        if (!existingMeal) {
          return { error: "Forbidden: Meal does not belong to the selected diet plan." as const };
        }
      } else {
        // Only allow creating custom meals inside the member's own assigned plan (never shared templates)
        if (dietPlan.memberId !== member.id) {
          return {
            error: "Forbidden: Cannot create custom meals on a shared template plan." as const,
          };
        }
        const customMeal = await tx.meal.create({
          data: {
            dietPlanId: dietPlan.id,
            tenantId: ctx.tenantId!,
            name: input.name,
            calories: input.calories,
            protein: input.protein,
            carbs: input.carbs,
            fats: input.fats,
            time: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            }),
            sortOrder: 99,
            items: [input.name],
          },
        });
        targetMealId = customMeal.id;
      }

      const log = await tx.dietLog.create({
        data: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          dietPlanId: dietPlan.id,
          mealId: targetMealId,
          consumed: true,
          actualCalories: input.calories,
          notes: `Logged via dashboard: ${input.name}`,
        },
      });

      return { log };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    return {
      success: true,
      data: {
        id: outcome.log.id,
        name: input.name,
        calories: input.calories,
        createdAt: outcome.log.createdAt,
      },
    };
  } catch (error) {
    console.error("Error logging meal:", error);
    return { success: false, error: "Failed to log meal" };
  }
}

/**
 * Fetches curated recipes.
 */
export async function getRecipes() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);
    const recipes = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.recipe.findMany({
        where: {
          isPublic: true,
          OR: [{ tenantId: ctx.tenantId! }, { tenantId: null }],
        },
        orderBy: { createdAt: "desc" },
      }),
    );
    return { success: true, data: recipes };
  } catch (error) {
    console.error("Error fetching recipes:", error);
    return { success: false, error: "Failed to load recipes" };
  }
}
