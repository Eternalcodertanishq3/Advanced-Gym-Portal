"use server";

import { auth } from "@/auth";
import { prisma, resolveTenantId } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getNotifications(userId: string) {
  const session = await auth();
  if (!session?.user || (session.user.id !== userId && session.user.role !== "SUPER_ADMIN")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const notifications = await prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return { success: true, data: notifications };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getAllSentNotifications() {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = {};
    if (session.user.role !== "SUPER_ADMIN") {
      if (!session.user.tenantId) {
        return { success: false, error: "Tenant context required" };
      }
      where.tenantId = session.user.tenantId;
    }

    const notifications = await prisma.notification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: { user: { select: { firstName: true, lastName: true } } },
      take: 50,
    });
    return { success: true, data: notifications };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function sendBroadcast(title: string, message: string, type: string) {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const trimmedTitle = title?.trim();
    const trimmedMessage = message?.trim();
    if (!trimmedTitle || !trimmedMessage) {
      return { success: false, error: "Title and message are required" };
    }

    const tenantId = session.user.tenantId || (await resolveTenantId()) || null;
    if (session.user.role !== "SUPER_ADMIN" && !tenantId) {
      return { success: false, error: "Tenant context missing" };
    }

    const BATCH_SIZE = 500;
    let cursorId: string | undefined;
    let totalSent = 0;

    while (true) {
      const users = await prisma.user.findMany({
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

      if (users.length === 0) break;

      await prisma.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          tenantId: u.tenantId ?? tenantId,
          title: trimmedTitle,
          body: trimmedMessage,
          type: (type || "ANNOUNCEMENT") as any,
          isRead: false,
        })),
      });

      totalSent += users.length;
      cursorId = users[users.length - 1].id;
      if (users.length < BATCH_SIZE) break;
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
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const result = await prisma.notification.updateMany({
      where: { id: notificationId, userId: session.user.id },
      data: { isRead: true, readAt: new Date() },
    });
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
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    await prisma.notification.updateMany({
      where: { userId: session.user.id, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    revalidatePath("/");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
