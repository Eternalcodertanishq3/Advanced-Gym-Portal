import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { NotificationService } from "@/lib/notification-service";
import { extractClientIp, readBoundedText } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Razorpay Webhook Handler
// ═══════════════════════════════════════════════════════════════

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1MB

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function recordIgnoredEvent(eventId: string, eventType: string) {
  try {
    await prisma.webhookEvent.create({
      data: {
        eventId,
        provider: "RAZORPAY",
        eventType: String(eventType || "ignored"),
      },
    });
  } catch {
    // Ignore duplicate idempotency record failures
  }
}

export async function POST(req: Request) {
  try {
    const ip = extractClientIp(req.headers);
    const limiter = await rateLimit(`api:webhook:razorpay:${ip}`, 120, 60);
    if (!limiter.success) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    // Fail closed if webhook secret is missing in any runtime environment
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error("CRITICAL: RAZORPAY_WEBHOOK_SECRET is not configured.");
      return NextResponse.json({ error: "Webhook configuration error" }, { status: 500 });
    }

    const signature = req.headers.get("x-razorpay-signature");
    if (!signature) {
      return NextResponse.json({ error: "Missing signature payload" }, { status: 400 });
    }

    const rawBody = await readBoundedText(req, MAX_WEBHOOK_BYTES);
    if (rawBody === null) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest("hex");

    if (!safeCompare(expectedSignature, signature)) {
      console.warn("Invalid signature verified on Razorpay Webhook.");
      return NextResponse.json({ error: "Signature verification failed" }, { status: 400 });
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const eventId = req.headers.get("x-razorpay-event-id") || payload.id;
    const eventType = payload.event;

    if (!eventId || typeof eventId !== "string") {
      return NextResponse.json({ error: "Missing event ID" }, { status: 400 });
    }

    // 1. Fast-path idempotency check
    const duplicateEvent = await prisma.webhookEvent.findUnique({
      where: { eventId },
    });

    if (duplicateEvent) {
      return NextResponse.json(
        { duplicate: true, message: "Webhook event already processed" },
        { status: 200 },
      );
    }

    // Handle payment capture events
    if (eventType === "payment.captured" || eventType === "order.paid") {
      const paymentEntity = payload?.payload?.payment?.entity;
      const razorpayPaymentId = paymentEntity?.id;
      const notes = paymentEntity?.notes || {};
      const { memberId, planId } = notes;

      if (!memberId || !planId || !razorpayPaymentId) {
        await recordIgnoredEvent(eventId, `${eventType}:missing_notes`);
        return NextResponse.json({ received: true, ignored: true });
      }

      const plan = await prisma.plan.findUnique({
        where: { id: planId },
        include: { tenant: { select: { id: true, currency: true } } },
      });

      if (!plan) {
        await recordIgnoredEvent(eventId, `${eventType}:plan_not_found`);
        return NextResponse.json({ received: true, ignored: true });
      }

      // Verify payment amount & currency match authoritative Plan record
      const expectedPaise = Math.round(Number(plan.price) * 100);
      const expectedCurrency = (plan.tenant?.currency || "INR").toUpperCase();
      const paidAmount = Number(paymentEntity.amount);
      const paidCurrency = String(paymentEntity.currency || "").toUpperCase();

      if (
        !Number.isFinite(paidAmount) ||
        paidAmount < expectedPaise ||
        paidCurrency !== expectedCurrency
      ) {
        console.warn("Razorpay payment amount/currency mismatch", {
          eventId,
          paidAmount,
          expectedPaise,
          paidCurrency,
          expectedCurrency,
        });
        await recordIgnoredEvent(eventId, `${eventType}:amount_mismatch`);
        return NextResponse.json({ received: true, ignored: true });
      }

      const { withTenantRLS } = await import("@/lib/rls");
      await withTenantRLS(plan.tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
        // 2. Insert event ID inside transaction
        await tx.webhookEvent.create({
          data: {
            eventId,
            provider: "RAZORPAY",
            eventType,
          },
        });

        // Lock member row FOR UPDATE to serialize concurrent webhook + client verifyPaymentSignature
        await tx.$queryRaw`SELECT id FROM members WHERE id = ${memberId} FOR UPDATE`;

        const user = await tx.user.findFirst({
          where: { member: { id: memberId }, deletedAt: null },
          select: { id: true, branchId: true, tenantId: true },
        });

        if (!user || (plan.tenantId && user.tenantId !== plan.tenantId)) {
          console.warn("Razorpay webhook user missing or cross-tenant mismatch", {
            eventId,
            memberId,
            planTenantId: plan.tenantId,
          });
          return;
        }

        // Only short-circuit if already COMPLETED (never short-circuit on prior FAILED record!)
        const existingPayment = await tx.payment.findUnique({
          where: { transactionId: razorpayPaymentId },
          select: { id: true, status: true },
        });
        if (existingPayment?.status === "COMPLETED") {
          return;
        }

        const now = new Date();
        const existingSub = await tx.subscription.findUnique({
          where: { memberId },
          select: { endDate: true, status: true },
        });
        const anchorDate =
          existingSub && existingSub.status === "ACTIVE" && existingSub.endDate > now
            ? existingSub.endDate
            : now;
        const endDate = new Date(anchorDate.getTime() + plan.duration * 24 * 60 * 60 * 1000);
        const branchId = user.branchId || null;

        const sub = await tx.subscription.upsert({
          where: { memberId },
          update: {
            planId: plan.id,
            startDate: now,
            endDate,
            amount: plan.price,
            status: "ACTIVE",
          },
          create: {
            memberId,
            planId: plan.id,
            startDate: now,
            endDate,
            amount: plan.price,
            status: "ACTIVE",
            branchId,
            tenantId: plan.tenantId,
          },
        });

        if (existingPayment) {
          await tx.payment.update({
            where: { id: existingPayment.id },
            data: {
              subscriptionId: sub.id,
              amount: plan.price,
              tax: 0,
              discount: 0,
              total: plan.price,
              status: "COMPLETED",
              branchId,
              tenantId: plan.tenantId,
            },
          });
        } else {
          await tx.payment.create({
            data: {
              memberId,
              subscriptionId: sub.id,
              amount: plan.price,
              tax: 0,
              discount: 0,
              total: plan.price,
              method: "ONLINE",
              type: "SUBSCRIPTION",
              status: "COMPLETED",
              transactionId: razorpayPaymentId,
              receiptNo: `REC-${Date.now()}-${crypto.randomInt(1000, 9999)}`,
              branchId,
              tenantId: plan.tenantId,
            },
          });
        }

        await tx.member.update({
          where: { id: memberId },
          data: { status: "ACTIVE" },
        });

        await tx.notification.create({
          data: {
            userId: user.id,
            tenantId: plan.tenantId,
            memberId,
            title: "Payment Successful",
            body: `Your payment of ₹${Number(plan.price)} for ${plan.name} was successful.`,
            type: "PAYMENT_RECEIVED",
          },
        });

        await tx.auditLog.create({
          data: {
            userId: user.id,
            tenantId: plan.tenantId,
            action: "CREATE",
            entityType: "PAYMENT",
            entityId: sub.id,
            newValue: { amount: plan.price, transactionId: razorpayPaymentId },
          },
        });
      });
    } else if (eventType === "payment.failed") {
      const paymentEntity = payload?.payload?.payment?.entity;
      const notes = paymentEntity?.notes || {};
      const { memberId, planId } = notes;

      if (!memberId || !planId) {
        await recordIgnoredEvent(eventId, `${eventType}:missing_notes`);
        return NextResponse.json({ received: true, ignored: true });
      }

      const plan = await prisma.plan.findUnique({
        where: { id: planId },
      });

      if (!plan) {
        await recordIgnoredEvent(eventId, `${eventType}:plan_not_found`);
        return NextResponse.json({ received: true, ignored: true });
      }

      let userEmailToNotify: string | null = null;
      let userFirstNameToNotify: string | null = null;
      let memberSubIdForDunning: string | null = null;

      const { withTenantRLS } = await import("@/lib/rls");
      await withTenantRLS(plan.tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
        await tx.webhookEvent.create({
          data: {
            eventId,
            provider: "RAZORPAY",
            eventType,
          },
        });

        const user = await tx.user.findFirst({
          where: { member: { id: memberId }, deletedAt: null },
        });
        if (!user || (plan.tenantId && user.tenantId !== plan.tenantId)) {
          return;
        }
        const branchId = user.branchId || null;

        const existingPayment = paymentEntity?.id
          ? await tx.payment.findUnique({
              where: { transactionId: paymentEntity.id },
              select: { id: true, status: true },
            })
          : null;

        if (!existingPayment) {
          await tx.payment.create({
            data: {
              memberId,
              amount: plan.price,
              total: plan.price,
              method: "ONLINE",
              type: "SUBSCRIPTION",
              status: "FAILED",
              receiptNo: `REC-${Date.now()}-${crypto.randomInt(1000, 9999)}`,
              transactionId: paymentEntity.id,
              branchId,
              tenantId: plan.tenantId,
              description: `Failed payment attempt for subscription plan ${plan.name}`,
            },
          });
        }

        if (user.email) {
          userEmailToNotify = user.email;
          userFirstNameToNotify = user.firstName;
          const memberSub = await tx.subscription.findUnique({ where: { memberId } });
          if (memberSub) {
            memberSubIdForDunning = memberSub.id;
          }
        }
      });

      if (userEmailToNotify) {
        const { DunningService } = await import("@/lib/dunning-service");
        if (memberSubIdForDunning) {
          await DunningService.handlePaymentFailure({
            subscriptionId: memberSubIdForDunning,
            memberId,
            tenantId: plan.tenantId || undefined,
            amount: Number(plan.price),
            failureReason: paymentEntity.error_description || "Payment failed via gateway",
          });
        }

        await NotificationService.sendEmail({
          to: userEmailToNotify,
          subject: "Payment Failed — GymFlow SaaS Subscription Alert",
          html: `
            <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #f1f1f1; border-radius: 12px;">
              <h2 style="color: #ef4444; font-size: 20px; font-weight: bold; margin-bottom: 16px;">Payment Verification Failed</h2>
              <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
                Hello ${escapeHtml(userFirstNameToNotify || "Member")},<br/><br/>
                We were unable to process your payment of <strong>₹${Number(plan.price)}</strong> for the subscription plan <strong>${escapeHtml(plan.name)}</strong>.
              </p>
              <div style="text-align: center; margin-bottom: 24px;">
                <a href="${process.env.NEXTAUTH_URL || "http://localhost:3000"}/member/subscription" 
                   style="background-color: #ef4444; color: #ffffff; padding: 12px 30px; font-weight: bold; font-size: 14px; text-decoration: none; border-radius: 8px; display: inline-block;">
                  Retry Payment Securely
                </a>
              </div>
              <p style="color: #64748b; font-size: 11px; line-height: 1.6;">
                If your bank account was debited, the amount will be automatically refunded by your card issuer/UPI provider within 3-5 business days.
              </p>
            </div>
          `,
        });
      }
    } else if (eventType === "payment.refunded" || eventType === "refund.processed") {
      const paymentId =
        payload?.payload?.refund?.entity?.payment_id || payload?.payload?.payment?.entity?.id;
      const { withTenantRLS } = await import("@/lib/rls");
      await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
        await tx.webhookEvent.create({
          data: {
            eventId,
            provider: "RAZORPAY",
            eventType,
          },
        });
        if (paymentId) {
          const payment = await tx.payment.findUnique({
            where: { transactionId: paymentId },
            select: {
              id: true,
              subscriptionId: true,
              memberId: true,
              createdAt: true,
            },
          });
          if (payment) {
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: "REFUNDED" },
            });
            if (payment.subscriptionId) {
              // Only cancel subscription if this refunded payment is the latest completed payment on it
              const newerPayment = await tx.payment.findFirst({
                where: {
                  subscriptionId: payment.subscriptionId,
                  status: "COMPLETED",
                  createdAt: { gt: payment.createdAt },
                },
                select: { id: true },
              });
              if (!newerPayment) {
                await tx.subscription.updateMany({
                  where: { id: payment.subscriptionId, status: "ACTIVE" },
                  data: { status: "CANCELLED" },
                });
                if (payment.memberId) {
                  await tx.member.updateMany({
                    where: { id: payment.memberId, status: "ACTIVE" },
                    data: { status: "EXPIRED" },
                  });
                }
              }
            }
          }
        }
      });
    } else {
      await prisma.webhookEvent.create({
        data: {
          eventId,
          provider: "RAZORPAY",
          eventType: String(eventType || "unknown"),
        },
      });
    }

    return NextResponse.json({ received: true });
  } catch (error: unknown) {
    // Graceful handling of concurrent duplicate webhook event deliveries (Prisma P2002)
    const isDuplicate =
      (error as any)?.code === "P2002" ||
      (error instanceof Error && error.message.includes("Unique constraint failed"));

    if (isDuplicate) {
      console.warn("Concurrent duplicate webhook processed idempotently.");
      return NextResponse.json(
        { received: true, duplicate: true, message: "Concurrent duplicate event handled." },
        { status: 200 },
      );
    }

    console.error("Razorpay webhook handler failure:", error);
    return NextResponse.json({ error: "Internal Webhook Error" }, { status: 500 });
  }
}
