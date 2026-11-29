"use server";

import { requireActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { withTenantRLS } from "@/lib/rls";

export async function getAttendanceHeatmapData(year: number, month: number) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "view:members")) {
      return { success: false, error: "Unauthorized" };
    }

    const startDate = new Date(Date.UTC(year, month, 1));
    const endDate = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59));

    const where: any = {
      date: {
        gte: startDate,
        lte: endDate,
      },
      deletedAt: null,
    };

    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const attendances = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.attendance.groupBy({
        by: ["date"],
        where,
        _count: {
          _all: true,
        },
      }),
    );

    const data = attendances.map((a) => {
      const count = a._count._all;
      let intensity = 0;
      if (count > 300) intensity = 4;
      else if (count > 250) intensity = 3;
      else if (count > 200) intensity = 2;
      else if (count > 150) intensity = 1;

      return {
        date: a.date.toISOString(),
        count,
        intensity,
      };
    });

    return { success: true, data };
  } catch (error: unknown) {
    console.error("Error fetching heatmap data:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) || "Failed to fetch heatmap data",
    };
  }
}
