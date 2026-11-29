"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

export async function getGymSettings() {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId;

    const settings = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.gymSetting.findMany({
        where: tenantId ? { tenantId } : {},
      }),
    );
    const settingsMap = settings.reduce((acc: Record<string, unknown>, setting) => {
      acc[setting.key] = setting.value;
      return acc;
    }, {});

    return { success: true, data: settingsMap };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : "Unauthorized" };
  }
}

export async function updateGymSetting(key: string, value: any) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId ?? null;

    const setting = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.gymSetting.findFirst({
        where: { key, tenantId },
      });

      return existing
        ? tx.gymSetting.update({
            where: { id: existing.id },
            data: { value, updatedBy: ctx.userId },
          })
        : tx.gymSetting.create({
            data: { key, value, tenantId, updatedBy: ctx.userId },
          });
    });

    revalidatePath("/admin/settings");
    return { success: true, data: setting };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : "Unauthorized" };
  }
}
