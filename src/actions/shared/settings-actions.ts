"use server";

import { auth } from "@/auth";
import { prisma, resolveTenantId } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function getGymSettings() {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || (await resolveTenantId()) || null;
    if (session.user.role !== "SUPER_ADMIN" && !tenantId) {
      return { success: false, error: "Tenant context required" };
    }

    const settings = await prisma.gymSetting.findMany({
      where: tenantId ? { tenantId } : {},
    });
    const settingsMap = settings.reduce((acc: Record<string, unknown>, setting) => {
      acc[setting.key] = setting.value;
      return acc;
    }, {});

    return { success: true, data: settingsMap };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function updateGymSetting(key: string, value: any) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || (await resolveTenantId()) || null;
    if (session.user.role !== "SUPER_ADMIN" && !tenantId) {
      return { success: false, error: "Tenant context required" };
    }

    const existing = await prisma.gymSetting.findFirst({
      where: { key, tenantId },
    });

    const setting = existing
      ? await prisma.gymSetting.update({
          where: { id: existing.id },
          data: { value, updatedBy: session.user.id },
        })
      : await prisma.gymSetting.create({
          data: { key, value, tenantId, updatedBy: session.user.id },
        });

    revalidatePath("/admin/settings");
    return { success: true, data: setting };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
