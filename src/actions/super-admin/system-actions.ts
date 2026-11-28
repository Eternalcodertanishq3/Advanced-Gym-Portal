"use server";

import prisma from "@/lib/prisma";
import { ensureSuperAdmin, recordAudit } from "@/lib/action-utils";
import { revalidatePath } from "next/cache";

/**
 * Calculates system-wide metrics for the dashboard.
 */
export async function getSystemMetrics() {
  try {
    await ensureSuperAdmin();

    const [membersCount, paymentsCount, attendanceCount, auditLogsCount] = await Promise.all([
      prisma.member.count(),
      prisma.payment.count(),
      prisma.attendance.count(),
      prisma.auditLog.count(),
    ]);

    const totalRecords = membersCount + paymentsCount + attendanceCount + auditLogsCount;
    const currentSize = 0;
    const allocatedSize = 0;
    const usagePercentage = 0;

    return {
      success: true,
      metrics: {
        databaseSize: `${currentSize} GB`,
        allocatedStorage: `${allocatedSize} GB`,
        usagePercentage,
        totalRecords,
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching system metrics:", error);
    return { success: false, error: "Failed to fetch system metrics" };
  }
}

/**
 * Fetches all database backups from the persistent store.
 */
export async function getBackups() {
  try {
    await ensureSuperAdmin();

    // Explicitly casting to any to handle cases where Prisma types haven't refreshed in IDE
    const backups = await prisma.backup.findMany({
      orderBy: { createdAt: "desc" },
    });

    return {
      success: true,
      backups: backups.map((b: any) => ({
        id: b.fileName,
        dbId: b.id,
        date: new Date(b.createdAt).toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        }),
        time: new Date(b.createdAt).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
        type: b.type,
        size: b.size,
        status: b.status,
      })),
    };
  } catch (error: unknown) {
    console.error("Error fetching backups:", error);
    return { success: false, error: "Failed to fetch backups" };
  }
}

/**
 * Triggers a new manual database snapshot.
 */
export async function triggerBackup(): Promise<{
  success: boolean;
  message?: string;
  error?: string;
}> {
  try {
    await ensureSuperAdmin();
    return {
      success: false,
      error:
        "Database backup requires server-side pg_dump configuration. This feature is not yet connected to a real backup pipeline. Contact your infrastructure administrator.",
    };
  } catch (error: unknown) {
    console.error("Backup trigger failed:", error);
    return { success: false, error: "Failed to initiate backup" };
  }
}

/**
 * Deletes a specific backup record.
 */
export async function deleteBackup(id: string) {
  try {
    const user = await ensureSuperAdmin();

    await prisma.backup.delete({
      where: { id },
    });

    await recordAudit({
      userId: user.id,
      action: "DELETE",
      entityType: "DATABASE_BACKUP",
      entityId: id,
    });

    revalidatePath("/super-admin/backups");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: "Failed to delete backup" };
  }
}

/**
 * Restores a specific database snapshot.
 * WARNING: This is a critical action.
 */
export async function restoreBackup(
  _id: string,
): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    await ensureSuperAdmin();
    return {
      success: false,
      error:
        "Database restore requires server-side pg_restore configuration. This feature is not yet connected to a real restore pipeline. Contact your infrastructure administrator.",
    };
  } catch (error: unknown) {
    console.error("Restore failed:", error);
    return { success: false, error: "Failed to restore backup" };
  }
}
