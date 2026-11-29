"use server";

import { prisma } from "@/lib/prisma";
import { NotificationService } from "@/lib/notification-service";
import { ensureSuperAdmin, recordAudit } from "@/lib/action-utils";
import { revalidatePath } from "next/cache";

/**
 * 🦅 EAGLE GYM — Automated Payment Reminders
 * Scans expiring subscriptions in cursor-paginated chunks with dedup guard.
 */
export async function triggerPaymentReminders() {
  try {
    const admin = await ensureSuperAdmin();

    const now = new Date();
    const threeDaysFromNow = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);

    const BATCH_SIZE = 100;
    let cursorId: string | undefined;
    let totalFound = 0;
    let sentCount = 0;

    while (true) {
      const batch = await prisma.subscription.findMany({
        where: {
          status: "ACTIVE",
          endDate: { gte: now, lte: threeDaysFromNow },
        },
        include: {
          member: {
            include: {
              user: {
                select: { id: true, firstName: true, email: true, phone: true },
              },
            },
          },
          plan: true,
        },
        take: BATCH_SIZE,
        ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
        orderBy: { id: "asc" },
      });

      if (batch.length === 0) break;

      totalFound += batch.length;
      cursorId = batch[batch.length - 1].id;

      // Skip members who already received an expiry reminder in the last 3 days
      const userIds = batch.map((s) => s.member.userId);
      const recentReminders = await prisma.notification.findMany({
        where: {
          userId: { in: userIds },
          type: "SUBSCRIPTION_EXPIRING",
          createdAt: { gte: threeDaysAgo },
        },
        select: { userId: true },
      });
      const alreadyNotified = new Set(recentReminders.map((r) => r.userId));

      const toSend = batch.filter((s) => !alreadyNotified.has(s.member.userId));

      // Process notifications in chunks of 10 concurrently
      for (let i = 0; i < toSend.length; i += 10) {
        const chunk = toSend.slice(i, i + 10);
        const results = await Promise.allSettled(
          chunk.map(async (sub) => {
            const { user } = sub.member;
            const { plan } = sub;

            const [emailRes, smsRes] = await Promise.all([
              NotificationService.sendEmail({
                to: user.email,
                subject: `Payment Reminder: Your ${plan.name} is expiring soon!`,
                html: `
                  <div style="font-family: sans-serif; color: #1e293b;">
                    <h2 style="color: #E85D26;">Eagle Gym Payment Reminder</h2>
                    <p>Hello <strong>${user.firstName}</strong>,</p>
                    <p>Your <strong>${plan.name}</strong> subscription is set to expire on <strong>${sub.endDate.toLocaleDateString()}</strong>.</p>
                    <p>To ensure uninterrupted access, please renew your subscription via the member portal.</p>
                  </div>
                `,
              }),
              user.phone
                ? NotificationService.sendSMS({
                    to: user.phone,
                    message: `Eagle Gym: Hi ${user.firstName}, your ${plan.name} expires on ${sub.endDate.toLocaleDateString()}. Renew now to avoid interruption!`,
                  })
                : Promise.resolve({ success: false }),
            ]);

            if (emailRes.success || smsRes.success) {
              await prisma.notification.create({
                data: {
                  userId: user.id,
                  memberId: sub.memberId,
                  tenantId: sub.tenantId,
                  title: "Subscription Expiring Soon",
                  body: `Your ${plan.name} expires on ${sub.endDate.toLocaleDateString()}.`,
                  type: "SUBSCRIPTION_EXPIRING",
                  sentEmail: Boolean(emailRes.success),
                },
              });
              return true;
            }
            return false;
          }),
        );

        for (const r of results) {
          if (r.status === "fulfilled" && r.value) sentCount++;
        }
      }

      if (batch.length < BATCH_SIZE) break;
    }

    await recordAudit({
      userId: admin.id,
      action: "UPDATE",
      entityType: "NOTIFICATIONS",
      entityId: "BULK_REMINDER",
      newValue: { sentCount, targetCount: totalFound },
    });

    revalidatePath("/super-admin");
    return { success: true, sentCount, totalFound };
  } catch (error: unknown) {
    console.error("Failed to trigger reminders:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
