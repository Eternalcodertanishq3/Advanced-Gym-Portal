"use server";

import { requireActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getEquipment(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:equipment")) {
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

    const [equipment, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.equipment.findMany({
          where: whereClause,
          orderBy: { name: "asc" },
          skip,
          take: safeLimit,
        }),
        tx.equipment.count({ where: whereClause }),
      ]),
    );

    return {
      success: true,
      data: serializeData({
        equipment,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      }),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function markEquipmentUnderMaintenance(id: string, notes?: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:equipment")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.equipment.findFirst({ where });
      if (!existing) return null;

      const item = await tx.equipment.update({
        where: { id: existing.id },
        data: {
          status: "UNDER_MAINTENANCE",
          notes: notes ? `[MAINTENANCE] ${notes}` : undefined,
        },
      });
      return { existing, item };
    });

    if (!outcome) {
      return { success: false, error: "Equipment not found" };
    }

    revalidatePath("/admin/equipment");
    if (outcome.existing.tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${outcome.existing.tenantId}`,
        "equipment:updated",
        {
          equipmentId: outcome.existing.id,
          status: "UNDER_MAINTENANCE",
        },
      );
    }

    return { success: true, data: serializeData(outcome.item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function resolveEquipmentMaintenance(id: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:equipment")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.equipment.findFirst({ where });
      if (!existing) return null;

      const updated = await tx.equipment.update({
        where: { id: existing.id },
        data: {
          status: "WORKING",
          lastService: new Date(),
        },
      });

      await tx.maintenanceLog.updateMany({
        where: { equipmentId: existing.id, status: { in: ["PENDING", "IN_PROGRESS"] } },
        data: { status: "COMPLETED", completedAt: new Date(), resolvedBy: ctx.userId },
      });

      return { existing, item: updated };
    });

    if (!outcome) {
      return { success: false, error: "Equipment not found" };
    }

    revalidatePath("/admin/equipment");
    if (outcome.existing.tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${outcome.existing.tenantId}`,
        "equipment:updated",
        {
          equipmentId: outcome.existing.id,
          status: "WORKING",
        },
      );
    }

    return { success: true, data: serializeData(outcome.item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
