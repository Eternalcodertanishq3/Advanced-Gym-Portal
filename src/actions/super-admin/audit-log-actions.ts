"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";

/**
 * Fetches system audit logs for the Super Admin.
 */
export async function getAuditLogs(page = 1, limit = 20, search = "") {
  try {
    await requireActionContext(["SUPER_ADMIN"]);

    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const where: any = {};
    if (search) {
      where.OR = [
        { action: { contains: search, mode: "insensitive" } },
        { entityType: { contains: search, mode: "insensitive" } },
        { user: { firstName: { contains: search, mode: "insensitive" } } },
        { user: { lastName: { contains: search, mode: "insensitive" } } },
      ];
    }

    const [logs, total] = await withTenantRLS("SUPER_ADMIN_BYPASS", (tx) =>
      Promise.all([
        tx.auditLog.findMany({
          where,
          include: {
            user: { select: { firstName: true, lastName: true, role: true, avatar: true } },
          },
          orderBy: { createdAt: "desc" },
          skip,
          take: safeLimit,
        }),
        tx.auditLog.count({ where }),
      ]),
    );

    return {
      success: true,
      data: {
        logs,
        pagination: {
          total,
          pages: Math.ceil(total / safeLimit),
          page: Math.max(1, page),
          limit: safeLimit,
        },
      },
    };
  } catch (error) {
    console.error("Error fetching audit logs:", error);
    return { success: false, error: "Failed to load audit logs" };
  }
}
