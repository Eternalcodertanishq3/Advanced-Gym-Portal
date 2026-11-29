"use server";

import { requireActionContext } from "@/lib/action-utils";
import prisma from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { razorpay } from "@/lib/razorpay";
import crypto from "crypto";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";
import { withTenantRLS } from "@/lib/rls";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Member Billing and Payment Actions
// ═══════════════════════════════════════════════════════════════

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Enforces Workspace Rule 4: renewals are blocked when > 30 days remain on an active subscription.
 */
function checkRenewalEligibility(subscription: { status: string; endDate: Date } | null) {
  if (!subscription || subscription.status !== "ACTIVE") {
    return { allowed: true as const };
  }
  const now = new Date();
  const end = new Date(subscription.endDate);
  if (end <= now) {
    return { allowed: true as const };
  }
  const daysRemaining = Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (daysRemaining > 30) {
    const opensOn = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    return {
      allowed: false as const,
      error: `Early renewal is locked. Renewal window opens on ${opensOn.toLocaleDateString()} (${daysRemaining} days remaining).`,
    };
  }
  return { allowed: true as const };
}

/**
 * Fetches the member's current subscription, transactions, and available payment methods.
 */
export async function getBillingInfo() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          subscription: {
            include: { plan: true },
          },
          payments: {
            orderBy: { createdAt: "desc" },
            take: 10,
          },
        },
      }),
    );

    if (!member) return { success: false, error: "Member not found" };

    const paymentMethods = [
      {
        id: "pm_online",
        brand: "razorpay",
        last4: "Online NetBanking/UPI",
        expMonth: 12,
        expYear: 2030,
        isDefault: true,
      },
    ];

    const invoices = member.payments.map((p) => ({
      id: p.id,
      amount: Number(p.total),
      date: p.createdAt instanceof Date ? p.createdAt.toISOString() : String(p.createdAt),
      status: p.status.toLowerCase(),
      receiptNo: p.receiptNo,
    }));

    return {
      success: true,
      data: serializeData({
        subscription: member.subscription,
        paymentMethods,
        invoices,
      }),
    };
  } catch (error) {
    console.error("Error fetching billing info:", error);
    return { success: false, error: "Failed to load billing details" };
  }
}

/**
 * Creates a Razorpay Order for a subscription plan purchase.
 */
export async function createCheckoutSession(planId: string) {
  try {
    const ctx = await requireActionContext(["MEMBER"]);
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      return { success: false, error: "Payment gateway is not configured." };
    }

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          user: {
            select: {
              tenantId: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
          subscription: { select: { status: true, endDate: true } },
        },
      }),
    );

    if (!member) return { success: false, error: "Member profile not found" };

    const eligibility = checkRenewalEligibility(member.subscription);
    if (!eligibility.allowed) {
      return { success: false, error: eligibility.error };
    }

    const plan = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.plan.findUnique({
        where: { id: planId },
      }),
    );

    if (!plan || !plan.isActive) return { success: false, error: "Plan not found or inactive" };

    const memberTenantId = ctx.tenantId!;
    if (plan.tenantId && plan.tenantId !== memberTenantId) {
      return { success: false, error: "Forbidden: Plan does not belong to your gym" };
    }

    const amountInPaise = Math.round(Number(plan.price) * 100);

    const order = await razorpay.orders.create({
      amount: amountInPaise,
      currency: "INR",
      receipt: `receipt_sub_${plan.id.slice(0, 8)}_${Date.now().toString().slice(-6)}`,
      notes: {
        memberId: member.id,
        planId: plan.id,
        userId: ctx.userId,
        tenantId: memberTenantId,
      },
    });

    return {
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        key: keyId,
        name: plan.name,
        description: plan.description || `Subscription: ${plan.name}`,
        member: {
          name: `${member.user.firstName} ${member.user.lastName}`.trim(),
          email: member.user.email,
          phone: member.user.phone || "",
        },
      },
    };
  } catch (error: unknown) {
    console.error("Razorpay order creation failed:", error);
    return {
      success: false,
      error: "Failed to initiate checkout session",
    };
  }
}

/**
 * Verifies the Razorpay payment signature AND binds the order's server-side notes/amount/capture status
 * inside an atomic transaction to prevent plan-swap exploits and webhook/callback races.
 */
export async function verifyPaymentSignature(data: {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
  planId: string;
}) {
  try {
    const ctx = await requireActionContext(["MEMBER"]);
    const keyId = process.env.RAZORPAY_KEY_ID;
    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !secret) {
      return { success: false, error: "Payment gateway is not configured." };
    }

    if (
      !data.razorpay_payment_id ||
      !data.razorpay_order_id ||
      !data.razorpay_signature ||
      !data.planId
    ) {
      return { success: false, error: "Missing payment verification fields." };
    }

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          user: { select: { tenantId: true, branchId: true } },
          subscription: { select: { status: true, endDate: true } },
        },
      }),
    );

    if (!member) return { success: false, error: "Member profile not found" };

    const eligibility = checkRenewalEligibility(member.subscription);
    if (!eligibility.allowed) {
      return { success: false, error: eligibility.error };
    }

    // 1. Verify HMAC-SHA256 signature (fail closed without any fallback secret)
    const generatedSignature = crypto
      .createHmac("sha256", secret)
      .update(`${data.razorpay_order_id}|${data.razorpay_payment_id}`)
      .digest("hex");

    if (!safeCompare(generatedSignature, data.razorpay_signature)) {
      return { success: false, error: "Payment verification failed. Invalid signature." };
    }

    // 2. Fetch order and payment from Razorpay to verify ownership, plan, amount, and captured status
    const [order, rzpPayment] = await Promise.all([
      razorpay.orders.fetch(data.razorpay_order_id),
      razorpay.payments.fetch(data.razorpay_payment_id),
    ]);

    const notes = (order?.notes || {}) as Record<string, string>;
    if (!notes.memberId || notes.memberId !== member.id) {
      return { success: false, error: "Payment order does not belong to this member." };
    }
    if (notes.tenantId && notes.tenantId !== ctx.tenantId) {
      return { success: false, error: "Payment order tenant mismatch." };
    }
    if (!notes.planId || notes.planId !== data.planId) {
      return { success: false, error: "Plan mismatch against payment order." };
    }

    if (rzpPayment.order_id !== data.razorpay_order_id) {
      return { success: false, error: "Payment does not belong to this order." };
    }
    if (rzpPayment.status !== "captured") {
      return { success: false, error: "Payment has not been captured yet." };
    }

    const verifiedPlanId = notes.planId;
    const plan = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.plan.findUnique({
        where: { id: verifiedPlanId },
      }),
    );

    if (!plan || !plan.isActive) return { success: false, error: "Plan not found" };

    const tenantId = ctx.tenantId!;
    if (plan.tenantId && plan.tenantId !== tenantId) {
      return { success: false, error: "Forbidden: Cross-tenant plan activation denied" };
    }

    const expectedPaise = Math.round(Number(plan.price) * 100);
    if (Number(order.amount) !== expectedPaise || Number(rzpPayment.amount) !== expectedPaise) {
      return { success: false, error: "Payment amount mismatch." };
    }

    let txOutcome: {
      alreadyProcessed: boolean;
      result?: { sub: any; payment: any };
    };

    try {
      txOutcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
        // Lock member row to prevent webhook/callback concurrent endDate extension
        await tx.$queryRaw`SELECT id FROM members WHERE id = ${member.id} AND "tenantId" = ${tenantId} FOR UPDATE`;

        // Atomic idempotency check inside transaction (only short-circuit settled payments)
        const existingPayment = await tx.payment.findFirst({
          where: { transactionId: data.razorpay_payment_id, status: "COMPLETED" },
        });
        if (existingPayment) {
          return { alreadyProcessed: true };
        }

        const existingSub = await tx.subscription.findUnique({
          where: { memberId: member.id },
        });

        const now = new Date();
        const baseDate =
          existingSub && existingSub.status === "ACTIVE" && existingSub.endDate > now
            ? new Date(existingSub.endDate)
            : now;
        const endDate = new Date(baseDate.getTime() + plan.duration * 24 * 60 * 60 * 1000);

        const sub = await tx.subscription.upsert({
          where: { memberId: member.id },
          update: {
            planId: plan.id,
            startDate:
              existingSub?.status === "ACTIVE" && existingSub.endDate > now
                ? existingSub.startDate
                : now,
            endDate,
            amount: plan.price,
            status: "ACTIVE",
            tenantId,
          },
          create: {
            memberId: member.id,
            planId: plan.id,
            startDate: now,
            endDate,
            amount: plan.price,
            status: "ACTIVE",
            branchId: member.user.branchId || ctx.branchId || null,
            tenantId,
          },
        });

        const payment = await tx.payment.create({
          data: {
            memberId: member.id,
            amount: plan.price,
            total: plan.price,
            method: "ONLINE",
            type: "SUBSCRIPTION",
            status: "COMPLETED",
            receiptNo: `REC-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
            transactionId: data.razorpay_payment_id,
            subscriptionId: sub.id,
            branchId: member.user.branchId || ctx.branchId || null,
            tenantId,
          },
        });

        await tx.member.update({
          where: { id: member.id },
          data: { status: "ACTIVE" },
        });

        return { alreadyProcessed: false, result: { sub, payment } };
      });
    } catch (txErr: any) {
      if (txErr?.code === "P2002") {
        return { success: true, message: "Payment already processed", alreadyProcessed: true };
      }
      throw txErr;
    }

    if (txOutcome.alreadyProcessed) {
      return { success: true, message: "Payment already processed", alreadyProcessed: true };
    }

    await triggerRealtimeEvent(`private-user-${ctx.userId}`, "payment:updated", {
      paymentId: txOutcome.result?.payment.id,
      status: "COMPLETED",
    });
    await triggerRealtimeEvent(`private-user-${ctx.userId}`, "notification", {
      id: `pay-${txOutcome.result?.payment.id}`,
      title: "Subscription Activated",
      body: `Your ${plan.name} plan is now active.`,
      type: "PAYMENT_RECEIVED",
      createdAt: new Date().toISOString(),
    });
    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "payment:updated", {
        paymentId: txOutcome.result?.payment.id,
      });
    }

    revalidatePath("/member/billing");
    revalidatePath("/member/subscription");
    return { success: true, data: serializeData(txOutcome.result) };
  } catch (error: unknown) {
    console.error("Signature verification failed:", error);
    return {
      success: false,
      error: "Signature verification failed",
    };
  }
}

/**
 * Updates the default payment method (simulated).
 */
export async function setDefaultPaymentMethod(_pmId: string) {
  try {
    await requireActionContext(["MEMBER"]);

    return { success: false, error: "Payment method management is not yet implemented." };
  } catch {
    return { success: false, error: "Failed to update payment method" };
  }
}
