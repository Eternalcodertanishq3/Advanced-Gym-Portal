"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getNotifications(userId: string) {
  try {
    const ctx = await requireActionContext();
    if (ctx.userId !== userId && ctx.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized" };
    }

    const notifications = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.notification.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    );
    return { success: true, data: notifications };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getAllSentNotifications() {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const where: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const notifications = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        include: { user: { select: { firstName: true, lastName: true } } },
        take: 50,
      }),
    );
    return { success: true, data: notifications };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function sendBroadcast(title: string, message: string, type: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);

    const trimmedTitle = title?.trim();
    const trimmedMessage = message?.trim();
    if (!trimmedTitle || !trimmedMessage) {
      return { success: false, error: "Title and message are required" };
    }

    const tenantId = ctx.tenantId;
    const BATCH_SIZE = 500;
    let cursorId: string | undefined;
    let totalSent = 0;

    while (true) {
      const batchResult = await withTenantRLS(ctx.rlsScope, async (tx) => {
        const users = await tx.user.findMany({
          where: {
            status: "ACTIVE",
            deletedAt: null,
            ...(tenantId ? { tenantId } : {}),
          },
          select: { id: true, tenantId: true },
          take: BATCH_SIZE,
          ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
          orderBy: { id: "asc" },
        });

        if (users.length === 0) return { count: 0, lastId: undefined as string | undefined };

        await tx.notification.createMany({
          data: users.map((u) => ({
            userId: u.id,
            tenantId: u.tenantId ?? tenantId,
            title: trimmedTitle,
            body: trimmedMessage,
            type: (type || "ANNOUNCEMENT") as any,
            isRead: false,
          })),
        });

        return { count: users.length, lastId: users[users.length - 1].id };
      });

      totalSent += batchResult.count;
      cursorId = batchResult.lastId;
      if (batchResult.count < BATCH_SIZE || !cursorId) break;
    }

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "broadcast", {
        id: `bcast-${Date.now()}`,
        title: trimmedTitle,
        body: trimmedMessage,
        type: type || "SYSTEM",
        createdAt: new Date().toISOString(),
      });
    }

    revalidatePath("/admin/notifications");
    return { success: true, totalSent };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function markAsRead(notificationId: string) {
  try {
    const ctx = await requireActionContext();
    const result = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.notification.updateMany({
        where: { id: notificationId, userId: ctx.userId },
        data: { isRead: true, readAt: new Date() },
      }),
    );
    if (result.count === 0) {
      return { success: false, error: "Notification not found" };
    }
    revalidatePath("/");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function markAllAsRead() {
  try {
    const ctx = await requireActionContext();
    await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.notification.updateMany({
        where: { userId: ctx.userId, isRead: false },
        data: { isRead: true, readAt: new Date() },
      }),
    );
    revalidatePath("/");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
