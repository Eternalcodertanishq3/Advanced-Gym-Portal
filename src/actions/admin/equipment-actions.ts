"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getEquipment(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user || !hasPermission(session.user.role, "manage:equipment")) {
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

    const [equipment, total] = await Promise.all([
      prisma.equipment.findMany({
        where: whereClause,
        orderBy: { name: "asc" },
        skip,
        take: safeLimit,
      }),
      prisma.equipment.count({ where: whereClause }),
    ]);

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
  const session = await auth();
  if (!session?.user || !hasPermission(session.user.role, "manage:equipment")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId;
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && tenantId) {
      where.tenantId = tenantId;
    }

    const existing = await prisma.equipment.findFirst({ where });
    if (!existing) {
      return { success: false, error: "Equipment not found" };
    }

    const item = await prisma.equipment.update({
      where: { id: existing.id },
      data: {
        status: "UNDER_MAINTENANCE",
        notes: notes ? `[MAINTENANCE] ${notes}` : undefined,
      },
    });

    revalidatePath("/admin/equipment");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "equipment:updated", {
        equipmentId: existing.id,
        status: "UNDER_MAINTENANCE",
      });
    }

    return { success: true, data: serializeData(item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function resolveEquipmentMaintenance(id: string) {
  const session = await auth();
  if (!session?.user || !hasPermission(session.user.role, "manage:equipment")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId;
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && tenantId) {
      where.tenantId = tenantId;
    }

    const existing = await prisma.equipment.findFirst({ where });
    if (!existing) {
      return { success: false, error: "Equipment not found" };
    }

    const item = await prisma.$transaction(async (tx) => {
      const updated = await tx.equipment.update({
        where: { id: existing.id },
        data: {
          status: "WORKING",
          lastService: new Date(),
        },
      });

      await tx.maintenanceLog.updateMany({
        where: { equipmentId: existing.id, status: { in: ["PENDING", "IN_PROGRESS"] } },
        data: { status: "COMPLETED", completedAt: new Date(), resolvedBy: session.user.id },
      });

      return updated;
    });

    revalidatePath("/admin/equipment");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "equipment:updated", {
        equipmentId: existing.id,
        status: "WORKING",
      });
    }

    return { success: true, data: serializeData(item) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
