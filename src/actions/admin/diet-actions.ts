"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";

export async function getDietPlans(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:diet")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      whereClause.tenantId = session.user.tenantId;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [plans, total] = await Promise.all([
      prisma.dietPlan.findMany({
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
      prisma.dietPlan.count({ where: whereClause }),
    ]);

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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:diet")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { isTemplate: true };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }

    const templates = await prisma.dietPlan.findMany({
      where,
      include: { meals: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:diet")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const plan = await prisma.dietPlan.create({
      data: {
        name: data.name,
        description: data.description,
        trainerId: data.trainerId,
        memberId: data.memberId,
        type: data.type,
        isTemplate: !data.memberId,
        tenantId: session.user.tenantId || null,
      },
    });

    revalidatePath("/trainer/diet");
    return { success: true, data: serializeData(plan) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
