"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function getWorkoutPlans(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      whereClause.tenantId = session.user.tenantId;
    }

    if (session.user.role === "MEMBER") {
      const member = await prisma.member.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });
      whereClause.OR = [{ isTemplate: true }, ...(member ? [{ memberId: member.id }] : [])];
    }

    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [plans, total] = await Promise.all([
      prisma.workoutPlan.findMany({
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
      prisma.workoutPlan.count({ where: whereClause }),
    ]);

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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:workout")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    let resolvedTrainerId = data.trainerId;
    if (!resolvedTrainerId) {
      const trainer = await prisma.trainer.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });
      resolvedTrainerId = trainer?.id;
    }

    const plan = await prisma.workoutPlan.create({
      data: {
        name: data.name,
        description: data.description,
        trainerId: resolvedTrainerId || null,
        memberId: data.memberId || null,
        isTemplate: !data.memberId,
        difficulty: (data.difficulty as any) || "BEGINNER",
        estimatedDuration: data.estimatedDuration ? Number(data.estimatedDuration) : undefined,
        tenantId: session.user.tenantId || null,
      },
    });

    revalidatePath("/trainer/workouts");
    return { success: true, data: plan };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getWorkoutTemplates() {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { isTemplate: true };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }

    const templates = await prisma.workoutPlan.findMany({
      where,
      include: { exercises: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return { success: true, data: templates };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
