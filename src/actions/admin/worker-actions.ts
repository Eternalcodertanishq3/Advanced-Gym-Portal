"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

const MAINTENANCE_ROLES = ["SUPER_ADMIN", "ADMIN", "MANAGER", "WORKER"] as const;

/**
 * Fetches dashboard statistics for the authenticated worker.
 */
export async function getWorkerDashboardStats() {
  try {
    const ctx = await requireActionContext(["WORKER"]);

    const stats = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const worker = await tx.worker.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          _count: {
            select: {
              tasks: { where: { status: { not: "COMPLETED" } } },
              maintenanceLogs: { where: { status: "PENDING" } },
            },
          },
        },
      });

      if (!worker) return null;

      const [recentTasks, faultyEquipment] = await Promise.all([
        tx.task.findMany({
          where: { workerId: worker.id, tenantId: ctx.tenantId! },
          orderBy: { createdAt: "desc" },
          take: 5,
        }),
        tx.equipment.count({
          where: {
            tenantId: ctx.tenantId!,
            status: { in: ["UNDER_MAINTENANCE", "OUT_OF_ORDER"] },
          },
        }),
      ]);

      return {
        pendingTasks: worker._count.tasks,
        activeMaintenance: worker._count.maintenanceLogs,
        faultyEquipment,
        recentTasks,
      };
    });

    if (!stats) return { success: false, error: "Worker profile not found" };

    return {
      success: true,
      data: serializeData(stats),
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
    const ctx = await requireActionContext([...MAINTENANCE_ROLES]);

    const tasks = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const worker = await tx.worker.findFirst({
        where: {
          userId: ctx.userId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        select: { id: true },
      });

      if (!worker) return null;

      return tx.task.findMany({
        where: {
          workerId: worker.id,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        orderBy: [{ status: "asc" }, { dueDate: "asc" }],
        take: 100,
      });
    });

    if (!tasks) return { success: false, error: "Worker not found" };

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
    const ctx = await requireActionContext([...MAINTENANCE_ROLES]);

    const allowedStatuses = new Set(["PENDING", "IN_PROGRESS", "COMPLETED"]);
    if (!allowedStatuses.has(status)) {
      return { success: false, error: "Invalid task status" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existingTask = await tx.task.findUnique({
        where: { id: taskId },
        include: { worker: { select: { userId: true } } },
      });

      if (!existingTask) {
        return { error: "Task not found" as const };
      }

      const isAdmin = ctx.role === "ADMIN" || ctx.role === "SUPER_ADMIN";
      if (!isAdmin && existingTask.worker.userId !== ctx.userId) {
        return { error: "Forbidden: You can only update your own tasks" as const };
      }

      if (ctx.role !== "SUPER_ADMIN" && existingTask.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      const updateData: any = { status };
      if (status === "COMPLETED") {
        updateData.completedAt = new Date();
        if (photoProof) updateData.photoProof = photoProof;
      }

      const task = await tx.task.update({
        where: { id: existingTask.id },
        data: updateData,
      });

      return { task, tenantId: existingTask.tenantId };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/worker/tasks");
    revalidatePath("/worker");

    if (outcome.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${outcome.tenantId}`, "task:updated", {
        taskId: outcome.task.id,
        status: outcome.task.status,
      });
    }

    return { success: true, data: serializeData(outcome.task) };
  } catch {
    return { success: false, error: "Failed to update task" };
  }
}

/**
 * Reports a maintenance issue for equipment.
 */
export async function reportMaintenanceIssue(equipmentId: string, issue: string) {
  try {
    const ctx = await requireActionContext([...MAINTENANCE_ROLES]);

    if (!issue?.trim()) {
      return { success: false, error: "Issue description is required" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const worker = await tx.worker.findFirst({
        where: {
          userId: ctx.userId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        select: { id: true },
      });

      if (!worker) return { error: "Worker not found" as const };

      const equipment = await tx.equipment.findUnique({
        where: { id: equipmentId },
      });

      if (!equipment) {
        return { error: "Equipment not found" as const };
      }

      if (ctx.role !== "SUPER_ADMIN" && equipment.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      const createdLog = await tx.maintenanceLog.create({
        data: {
          equipmentId,
          issue: issue.trim(),
          workerId: worker.id,
          tenantId: equipment.tenantId ?? ctx.tenantId,
          status: "PENDING",
        },
      });

      await tx.equipment.update({
        where: { id: equipmentId },
        data: { status: "UNDER_MAINTENANCE" },
      });

      return { log: createdLog, tenantId: equipment.tenantId };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/worker/equipment");
    revalidatePath("/admin/equipment");

    if (outcome.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${outcome.tenantId}`, "equipment:updated", {
        equipmentId,
        status: "UNDER_MAINTENANCE",
      });
    }

    return { success: true, data: serializeData(outcome.log) };
  } catch {
    return { success: false, error: "Failed to report issue" };
  }
}

/**
 * Fetches maintenance logs scoped to the staff member's tenant.
 */
export async function getMaintenanceLogs() {
  try {
    const ctx = await requireActionContext([...MAINTENANCE_ROLES]);

    const where: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.equipment = { tenantId: ctx.tenantId! };
    }

    const logs = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.maintenanceLog.findMany({
        where,
        include: {
          equipment: true,
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );

    return { success: true, data: serializeData(logs) };
  } catch {
    return { success: false, error: "Failed to load maintenance logs" };
  }
}
