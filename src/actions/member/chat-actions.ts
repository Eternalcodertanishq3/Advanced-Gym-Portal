"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

/**
 * Fetches messages for a specific conversation after verifying participation.
 */
export async function getConversationMessages(conversationId: string) {
  if (!conversationId) return { success: true, data: [] };

  try {
    const ctx = await requireActionContext();

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: { id: true, participantIds: true, tenantId: true },
      });

      if (!conversation) {
        return { error: "Conversation not found" as const };
      }

      if (
        ctx.role !== "SUPER_ADMIN" &&
        (!conversation.participantIds.includes(ctx.userId) ||
          conversation.tenantId !== ctx.tenantId)
      ) {
        return { error: "Forbidden: Not a conversation participant" as const };
      }

      const messages = await tx.message.findMany({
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

      await tx.message.updateMany({
        where: {
          conversationId,
          receiverId: ctx.userId,
          readAt: null,
        },
        data: {
          readAt: new Date(),
          readBy: {
            push: ctx.userId,
          },
        },
      });

      return { messages };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };
    return { success: true, data: outcome.messages };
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
  const trimmedContent = content?.trim();
  if (!trimmedContent || trimmedContent.length > 4000) {
    return { success: false, error: "Message must be between 1 and 4000 characters" };
  }

  try {
    const ctx = await requireActionContext();

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const [sender, receiver] = await Promise.all([
        tx.user.findUnique({
          where: { id: ctx.userId },
          select: { firstName: true },
        }),
        tx.user.findUnique({
          where: { id: receiverId },
          select: { id: true, tenantId: true, status: true, deletedAt: true },
        }),
      ]);

      if (!receiver || receiver.deletedAt || receiver.status !== "ACTIVE") {
        return { error: "Recipient not found" as const };
      }

      if (ctx.role !== "SUPER_ADMIN" && receiver.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant messaging denied" as const };
      }

      let targetConversationId = conversationId || undefined;

      if (targetConversationId) {
        const existing = await tx.conversation.findUnique({
          where: { id: targetConversationId },
          select: { id: true, participantIds: true, tenantId: true },
        });
        if (!existing) {
          return { error: "Conversation not found" as const };
        }
        if (
          !existing.participantIds.includes(ctx.userId) ||
          !existing.participantIds.includes(receiverId) ||
          (ctx.role !== "SUPER_ADMIN" && existing.tenantId !== ctx.tenantId)
        ) {
          return { error: "Forbidden: Invalid conversation participants" as const };
        }
      } else {
        const existingConversation = await tx.conversation.findFirst({
          where: {
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
            participantIds: {
              hasEvery: [ctx.userId, receiverId],
            },
          },
        });

        if (existingConversation) {
          targetConversationId = existingConversation.id;
        } else {
          const newConversation = await tx.conversation.create({
            data: {
              participantIds: [ctx.userId, receiverId],
              tenantId: ctx.tenantId || receiver.tenantId || null,
            },
          });
          targetConversationId = newConversation.id;
        }
      }

      const message = await tx.message.create({
        data: {
          conversationId: targetConversationId,
          senderId: ctx.userId,
          receiverId,
          tenantId: ctx.tenantId || receiver.tenantId || null,
          content: trimmedContent,
        },
      });
      await tx.conversation.update({
        where: { id: targetConversationId },
        data: { updatedAt: new Date() },
      });

      return {
        message,
        targetConversationId,
        senderFirstName: sender?.firstName || "Member",
      };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${receiverId}`, "message:new", {
      id: outcome.message.id,
      conversationId: outcome.targetConversationId,
      senderId: ctx.userId,
      receiverId,
      content: outcome.message.content,
      createdAt: outcome.message.createdAt.toISOString(),
    });

    await triggerRealtimeEvent(`private-user-${receiverId}`, "notification", {
      id: `msg-${outcome.message.id}`,
      title: `New message from ${outcome.senderFirstName}`,
      body: trimmedContent.slice(0, 120),
      type: "MESSAGE",
      createdAt: outcome.message.createdAt.toISOString(),
    });

    revalidatePath("/member/messages");
    return { success: true, data: outcome.message };
  } catch (error) {
    console.error("Failed to send message:", error);
    return { success: false, error: "Database error" };
  }
}
