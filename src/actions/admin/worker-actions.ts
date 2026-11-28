"use server";

import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { revalidatePath } from "next/cache";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

const MAINTENANCE_ROLES = new Set(["SUPER_ADMIN", "ADMIN", "MANAGER", "WORKER"]);

/**
 * Fetches dashboard statistics for the authenticated worker.
 */
export async function getWorkerDashboardStats() {
  try {
    const session = await auth();
    if (!session?.user?.id || session.user.role !== "WORKER") {
      return { success: false, error: "Unauthorized" };
    }

    const worker = await prisma.worker.findUnique({
      where: { userId: session.user.id },
      include: {
        _count: {
          select: {
            tasks: { where: { status: { not: "COMPLETED" } } },
            maintenanceLogs: { where: { status: "PENDING" } },
          },
        },
      },
    });

    if (!worker) return { success: false, error: "Worker profile not found" };

    const tenantFilter = session.user.tenantId ? { tenantId: session.user.tenantId } : {};

    const [recentTasks, faultyEquipment] = await Promise.all([
      prisma.task.findMany({
        where: { workerId: worker.id },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
      prisma.equipment.count({
        where: {
          ...tenantFilter,
          status: { in: ["UNDER_MAINTENANCE", "OUT_OF_ORDER"] },
        },
      }),
    ]);

    return {
      success: true,
      data: serializeData({
        pendingTasks: worker._count.tasks,
        activeMaintenance: worker._count.maintenanceLogs,
        faultyEquipment,
        recentTasks,
      }),
    };
  } catch (error: unknown) {
    console.error("Error fetching worker stats:", error);
    return { success: false, error: "Failed to load dashboard data" };
  }
}

/**
 * Fetches tasks assigned to the authenticated worker.
 */
export async function getWorkerTasks() {
  try {
    const session = await auth();
    if (!session?.user?.id || !MAINTENANCE_ROLES.has(session.user.role)) {
      return { success: false, error: "Unauthorized" };
    }

    const worker = await prisma.worker.findUnique({
      where: { userId: session.user.id },
    });

    if (!worker) return { success: false, error: "Worker not found" };

    const tasks = await prisma.task.findMany({
      where: { workerId: worker.id },
      orderBy: [{ status: "asc" }, { dueDate: "asc" }],
      take: 100,
    });

    return { success: true, data: serializeData(tasks) };
  } catch {
    return { success: false, error: "Failed to load tasks" };
  }
}

/**
 * Updates the status of a specific task owned by the worker (or managed by admin).
 */
export async function updateTaskStatus(taskId: string, status: string, photoProof?: string) {
  try {
    const session = await auth();
    if (!session?.user?.id || !MAINTENANCE_ROLES.has(session.user.role)) {
      return { success: false, error: "Unauthorized" };
    }

    const allowedStatuses = new Set(["PENDING", "IN_PROGRESS", "COMPLETED"]);
    if (!allowedStatuses.has(status)) {
      return { success: false, error: "Invalid task status" };
    }

    const existingTask = await prisma.task.findUnique({
      where: { id: taskId },
      include: { worker: { select: { userId: true } } },
    });

    if (!existingTask) {
      return { success: false, error: "Task not found" };
    }

    const isAdmin = session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN";
    if (!isAdmin && existingTask.worker.userId !== session.user.id) {
      return { success: false, error: "Forbidden: You can only update your own tasks" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      existingTask.tenantId &&
      existingTask.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    const updateData: any = { status };
    if (status === "COMPLETED") {
      updateData.completedAt = new Date();
      if (photoProof) updateData.photoProof = photoProof;
    }

    const task = await prisma.task.update({
      where: { id: existingTask.id },
      data: updateData,
    });

    revalidatePath("/worker/tasks");
    revalidatePath("/worker");

    if (existingTask.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existingTask.tenantId}`, "task:updated", {
        taskId: task.id,
        status: task.status,
      });
    }

    return { success: true, data: serializeData(task) };
  } catch {
    return { success: false, error: "Failed to update task" };
  }
}

/**
 * Reports a maintenance issue for equipment.
 */
export async function reportMaintenanceIssue(equipmentId: string, issue: string) {
  try {
    const session = await auth();
    if (!session?.user?.id || !MAINTENANCE_ROLES.has(session.user.role)) {
      return { success: false, error: "Unauthorized" };
    }

    if (!issue?.trim()) {
      return { success: false, error: "Issue description is required" };
    }

    const worker = await prisma.worker.findUnique({
      where: { userId: session.user.id },
    });

    if (!worker) return { success: false, error: "Worker not found" };

    const equipment = await prisma.equipment.findUnique({
      where: { id: equipmentId },
    });

    if (!equipment) {
      return { success: false, error: "Equipment not found" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      equipment.tenantId &&
      equipment.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    const log = await prisma.$transaction(async (tx) => {
      const createdLog = await tx.maintenanceLog.create({
        data: {
          equipmentId,
          issue: issue.trim(),
          workerId: worker.id,
          status: "PENDING",
        },
      });

      await tx.equipment.update({
        where: { id: equipmentId },
        data: { status: "UNDER_MAINTENANCE" },
      });

      return createdLog;
    });

    revalidatePath("/worker/equipment");
    revalidatePath("/admin/equipment");

    if (equipment.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${equipment.tenantId}`, "equipment:updated", {
        equipmentId,
        status: "UNDER_MAINTENANCE",
      });
    }

    return { success: true, data: serializeData(log) };
  } catch {
    return { success: false, error: "Failed to report issue" };
  }
}

/**
 * Fetches maintenance logs scoped to the staff member's tenant.
 */
export async function getMaintenanceLogs() {
  try {
    const session = await auth();
    if (!session?.user?.id || !MAINTENANCE_ROLES.has(session.user.role)) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = {};
    if (session.user.role !== "SUPER_ADMIN") {
      if (!session.user.tenantId) {
        return { success: false, error: "Tenant context required" };
      }
      where.equipment = { tenantId: session.user.tenantId };
    }

    const logs = await prisma.maintenanceLog.findMany({
      where,
      include: {
        equipment: true,
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    return { success: true, data: serializeData(logs) };
  } catch {
    return { success: false, error: "Failed to load maintenance logs" };
  }
}
