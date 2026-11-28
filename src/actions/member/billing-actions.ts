"use server";

import { auth } from "@/auth";
import prisma from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { razorpay } from "@/lib/razorpay";
import crypto from "crypto";
import { serializeData } from "@/lib/utils";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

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
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: {
        subscription: {
          include: { plan: true },
        },
        payments: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    });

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
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: {
        user: { select: { tenantId: true } },
        subscription: { select: { status: true, endDate: true } },
      },
    });

    if (!member) return { success: false, error: "Member profile not found" };

    const eligibility = checkRenewalEligibility(member.subscription);
    if (!eligibility.allowed) {
      return { success: false, error: eligibility.error };
    }

    const plan = await prisma.plan.findUnique({
      where: { id: planId },
    });

    if (!plan || !plan.isActive) return { success: false, error: "Plan not found or inactive" };

    const memberTenantId = session.user.tenantId || member.user.tenantId;
    if (memberTenantId && plan.tenantId && plan.tenantId !== memberTenantId) {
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
        userId: session.user.id,
        tenantId: memberTenantId || plan.tenantId || "",
      },
    });

    const keyId = process.env.RAZORPAY_KEY_ID;
    if (!keyId && process.env.NODE_ENV === "production") {
      throw new Error("CRITICAL: RAZORPAY_KEY_ID is missing in production!");
    }

    return {
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        key: keyId || "mock_key_id",
        name: plan.name,
        description: plan.description || `Subscription: ${plan.name}`,
        member: {
          name: session.user.name || `${session.user.firstName} ${session.user.lastName}`,
          email: session.user.email,
          phone: (session.user as any).phone || "",
        },
      },
    };
  } catch (error: unknown) {
    console.error("Razorpay order creation failed:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) ||
        "Failed to initiate checkout session",
    };
  }
}

/**
 * Verifies the Razorpay payment signature AND binds the order's server-side notes/amount
 * inside an atomic transaction to prevent plan-swap exploits and webhook/callback races.
 */
export async function verifyPaymentSignature(data: {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
  planId: string;
}) {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: {
        user: { select: { tenantId: true, branchId: true } },
        subscription: { select: { status: true, endDate: true } },
      },
    });

    if (!member) return { success: false, error: "Member profile not found" };

    const eligibility = checkRenewalEligibility(member.subscription);
    if (!eligibility.allowed) {
      return { success: false, error: eligibility.error };
    }

    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret && process.env.NODE_ENV === "production") {
      throw new Error("CRITICAL: RAZORPAY_KEY_SECRET is missing in production!");
    }

    // 1. Verify HMAC-SHA256 signature
    const generatedSignature = crypto
      .createHmac("sha256", secret || "mock_key_secret")
      .update(`${data.razorpay_order_id}|${data.razorpay_payment_id}`)
      .digest("hex");

    if (!safeCompare(generatedSignature, data.razorpay_signature)) {
      return { success: false, error: "Payment verification failed. Invalid signature." };
    }

    // 2. Bind order notes & paid amount from Razorpay Order API when live credentials are configured
    let verifiedPlanId = data.planId;
    if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
      const order = await razorpay.orders.fetch(data.razorpay_order_id);
      const notes = (order?.notes || {}) as Record<string, string>;
      if (notes.memberId && notes.memberId !== member.id) {
        return { success: false, error: "Payment order does not belong to this member." };
      }
      if (notes.planId) {
        if (notes.planId !== data.planId) {
          return { success: false, error: "Plan mismatch against payment order." };
        }
        verifiedPlanId = notes.planId;
      }
      const planForCheck = await prisma.plan.findUnique({ where: { id: verifiedPlanId } });
      if (!planForCheck) return { success: false, error: "Plan not found" };
      const expectedPaise = Math.round(Number(planForCheck.price) * 100);
      if (Number(order.amount) !== expectedPaise) {
        return { success: false, error: "Payment amount mismatch." };
      }
    }

    const plan = await prisma.plan.findUnique({
      where: { id: verifiedPlanId },
    });

    if (!plan || !plan.isActive) return { success: false, error: "Plan not found" };

    const tenantId = session.user.tenantId || member.user.tenantId || plan.tenantId || null;
    if (tenantId && plan.tenantId && plan.tenantId !== tenantId) {
      return { success: false, error: "Forbidden: Cross-tenant plan activation denied" };
    }

    const { withTenantRLS } = await import("@/lib/rls");

    let txOutcome: {
      alreadyProcessed: boolean;
      result?: { sub: any; payment: any };
    };

    try {
      txOutcome = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
        // Atomic idempotency check inside transaction
        const existingPayment = await tx.payment.findFirst({
          where: { transactionId: data.razorpay_payment_id },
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
            branchId: member.user.branchId || session.user.branchId || null,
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
            branchId: member.user.branchId || session.user.branchId || null,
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

    await triggerRealtimeEvent(`private-user-${session.user.id}`, "payment:updated", {
      paymentId: txOutcome.result?.payment.id,
      status: "COMPLETED",
    });
    await triggerRealtimeEvent(`private-user-${session.user.id}`, "notification", {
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
      error:
        (error instanceof Error ? error.message : String(error)) || "Signature verification failed",
    };
  }
}

/**
 * Updates the default payment method (simulated).
 */
export async function setDefaultPaymentMethod(_pmId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    return { success: false, error: "Payment method management is not yet implemented." };
  } catch {
    return { success: false, error: "Failed to update payment method" };
  }
}
