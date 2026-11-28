"use server";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

/**
 * Fetches messages for a specific conversation after verifying participation.
 */
export async function getConversationMessages(conversationId: string) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Unauthorized" };
  if (!conversationId) return { success: true, data: [] };

  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, participantIds: true, tenantId: true },
    });

    if (!conversation) {
      return { success: false, error: "Conversation not found" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      !conversation.participantIds.includes(session.user.id)
    ) {
      return { success: false, error: "Forbidden: Not a conversation participant" };
    }

    const messages = await prisma.message.findMany({
      where: { conversationId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      take: 200,
      include: {
        sender: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            avatar: true,
          },
        },
      },
    });

    // Mark messages as read
    await prisma.message.updateMany({
      where: {
        conversationId,
        receiverId: session.user.id,
        readAt: null,
      },
      data: {
        readAt: new Date(),
        readBy: {
          push: session.user.id,
        },
      },
    });

    return { success: true, data: messages };
  } catch (error) {
    console.error("Failed to fetch messages:", error);
    return { success: false, error: "Database error" };
  }
}

/**
 * Sends a message in a conversation with participant + tenant validation and realtime Pusher delivery.
 */
export async function sendMessage({
  receiverId,
  content,
  conversationId,
}: {
  receiverId: string;
  content: string;
  conversationId?: string;
}) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Unauthorized" };

  const trimmedContent = content?.trim();
  if (!trimmedContent || trimmedContent.length > 4000) {
    return { success: false, error: "Message must be between 1 and 4000 characters" };
  }

  try {
    const receiver = await prisma.user.findUnique({
      where: { id: receiverId },
      select: { id: true, tenantId: true, status: true, deletedAt: true },
    });

    if (!receiver || receiver.deletedAt || receiver.status !== "ACTIVE") {
      return { success: false, error: "Recipient not found" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      receiver.tenantId &&
      receiver.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant messaging denied" };
    }

    let targetConversationId = conversationId || undefined;

    if (targetConversationId) {
      const existing = await prisma.conversation.findUnique({
        where: { id: targetConversationId },
        select: { id: true, participantIds: true },
      });
      if (!existing) {
        return { success: false, error: "Conversation not found" };
      }
      if (
        !existing.participantIds.includes(session.user.id) ||
        !existing.participantIds.includes(receiverId)
      ) {
        return { success: false, error: "Forbidden: Invalid conversation participants" };
      }
    } else {
      const existingConversation = await prisma.conversation.findFirst({
        where: {
          participantIds: {
            hasEvery: [session.user.id, receiverId],
          },
        },
      });

      if (existingConversation) {
        targetConversationId = existingConversation.id;
      } else {
        const newConversation = await prisma.conversation.create({
          data: {
            participantIds: [session.user.id, receiverId],
            tenantId: session.user.tenantId || receiver.tenantId || null,
          },
        });
        targetConversationId = newConversation.id;
      }
    }

    const [message] = await prisma.$transaction([
      prisma.message.create({
        data: {
          conversationId: targetConversationId,
          senderId: session.user.id,
          receiverId,
          content: trimmedContent,
        },
      }),
      prisma.conversation.update({
        where: { id: targetConversationId },
        data: { updatedAt: new Date() },
      }),
    ]);

    await triggerRealtimeEvent(`private-user-${receiverId}`, "message:new", {
      id: message.id,
      conversationId: targetConversationId,
      senderId: session.user.id,
      receiverId,
      content: message.content,
      createdAt: message.createdAt.toISOString(),
    });

    await triggerRealtimeEvent(`private-user-${receiverId}`, "notification", {
      id: `msg-${message.id}`,
      title: `New message from ${session.user.firstName || "Member"}`,
      body: trimmedContent.slice(0, 120),
      type: "MESSAGE",
      createdAt: message.createdAt.toISOString(),
    });

    revalidatePath("/member/messages");
    return { success: true, data: message };
  } catch (error) {
    console.error("Failed to send message:", error);
    return { success: false, error: "Database error" };
  }
}
