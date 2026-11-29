"use server";

import prisma, { resolveTenantId } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { recordAudit, requireActionContext, verifyActiveSession } from "@/lib/action-utils";
import { ensurePermission } from "@/lib/permissions";
import { auth } from "@/auth";

const PUBLIC_CONFIG_KEYS = new Set([
  "gymName",
  "gym_name",
  "tagline",
  "heroTitle",
  "heroSubtitle",
  "contactEmail",
  "contactPhone",
  "address",
  "paymentMethods",
  "maintenanceMode",
  "maintenance_mode",
  "currency",
  "logo",
]);

export async function getSystemConfig(options?: { publicOnly?: boolean }): Promise<{
  success: boolean;
  config: Record<string, any>;
  error?: string;
}> {
  try {
    const publicOnly = options?.publicOnly === true;
    const session = await auth();
    let isAdmin = false;
    let verifiedTenantId: string | null = null;

    if (!publicOnly && session?.user?.id) {
      try {
        const liveUser = await verifyActiveSession();
        isAdmin = liveUser.role === "SUPER_ADMIN" || liveUser.role === "ADMIN";
        verifiedTenantId = liveUser.tenantId;
      } catch {
        isAdmin = false;
      }
    }

    const tenantId = publicOnly
      ? (await resolveTenantId()) || null
      : verifiedTenantId || session?.user?.tenantId || (await resolveTenantId()) || null;

    const settings = await prisma.gymSetting.findMany({
      where: {
        ...(tenantId ? { tenantId } : { tenantId: null }),
        ...(publicOnly || !isAdmin ? { key: { in: Array.from(PUBLIC_CONFIG_KEYS) } } : {}),
      },
    });

    const config: Record<string, any> = {};
    settings.forEach((s) => {
      config[s.key] = s.value;
    });

    return { success: true, config };
  } catch (error: unknown) {
    console.error("Failed to fetch system config:", error);
    return { success: false, error: "Failed to load system settings", config: {} };
  }
}

export async function updateSystemConfig(data: Record<string, any>) {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { success: false, error: "Invalid configuration payload" };
    }

    const ctx = await requireActionContext(["SUPER_ADMIN", "ADMIN"]);
    if (ctx.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized: Super Admin access required" };
    }
    const user = await ensurePermission("manage:system");
    const updatedBy = user.id;
    const tenantId = ctx.tenantId ?? (await resolveTenantId()) ?? null;
    if (!tenantId && ctx.role !== "SUPER_ADMIN") {
      return { success: false, error: "Tenant context required" };
    }

    const oldSettings = await prisma.gymSetting.findMany({
      where: { key: { in: Object.keys(data) }, tenantId },
    });
    const oldValue: Record<string, any> = {};
    oldSettings.forEach((s) => (oldValue[s.key] = s.value));

    await prisma.$transaction(async (tx) => {
      for (const [key, value] of Object.entries(data)) {
        const existing = await tx.gymSetting.findFirst({
          where: { key, tenantId },
        });
        if (existing) {
          await tx.gymSetting.update({
            where: { id: existing.id },
            data: { value, updatedBy },
          });
        } else {
          await tx.gymSetting.create({
            data: { key, value, tenantId, updatedBy },
          });
        }
      }
    });

    await recordAudit({
      userId: user.id,
      tenantId,
      action: "UPDATE",
      entityType: "SYSTEM_CONFIG",
      entityId: tenantId || "GLOBAL",
      oldValue,
      newValue: data,
    });

    revalidatePath("/super-admin/system-config");
    revalidatePath("/");
    return { success: true };
  } catch (error: unknown) {
    console.error("Failed to update system config:", error);
    return { success: false, error: "Failed to update system settings" };
  }
}
