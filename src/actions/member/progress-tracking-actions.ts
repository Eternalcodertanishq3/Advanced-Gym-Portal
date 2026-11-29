"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";

export async function getMemberProgress(memberId: string) {
  try {
    const ctx = await requireActionContext([
      "MEMBER",
      "TRAINER",
      "ADMIN",
      "MANAGER",
      "SUPER_ADMIN",
    ]);

    const logs = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findUnique({
        where: { id: memberId },
        select: { id: true, userId: true, tenantId: true },
      });
      if (!member) {
        return null;
      }

      if (ctx.role === "MEMBER") {
        if (member.userId !== ctx.userId || member.tenantId !== ctx.tenantId) {
          return "FORBIDDEN" as const;
        }
      } else if (ctx.role !== "SUPER_ADMIN") {
        if (!member.tenantId || member.tenantId !== ctx.tenantId) {
          return "FORBIDDEN" as const;
        }
      }

      return tx.workoutLog.findMany({
        where: { memberId },
        orderBy: { createdAt: "asc" },
      });
    });

    if (logs === null || logs === "FORBIDDEN") {
      return { success: false, error: "Unauthorized" };
    }

    return { success: true, data: logs };
  } catch {
    return { success: false, error: "Failed to load progress" };
  }
}
