"use server";

import { prisma } from "@/lib/prisma";
import { requireActionContext, recordAudit } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

/**
 * 🦅 GymFlow SaaS — Tenant SaaS Subscription Management Actions
 */

/**
 * 1. Fetch current tenant subscription details & available plans
 */
export async function getCurrentTenantSubscription() {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    if (!ctx.tenantId) {
      return { success: false, error: "No tenant context associated with this user" };
    }

    const [tenant, plans] = await withTenantRLS(ctx.rlsScope, async (tx) =>
      Promise.all([
        tx.tenant.findUnique({
          where: { id: ctx.tenantId! },
          include: { saasPlan: true },
        }),
        tx.saaSPlan.findMany({
          where: { isActive: true },
          orderBy: { price: "asc" },
        }),
      ]),
    );

    if (!tenant) {
      return { success: false, error: "Tenant records not found" };
    }

    return {
      success: true,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        currency: tenant.currency,
        saasPlanId: tenant.saasPlanId,
        saasStatus: tenant.saasStatus,
        saasExpiry: tenant.saasExpiry,
        saasPlan: tenant.saasPlan,
      },
      plans: plans.map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price.toString(),
        interval: p.interval,
        maxBranches: p.maxBranches,
        maxMembers: p.maxMembers,
        features: p.features,
      })),
    };
  } catch (error) {
    console.error("Error loading tenant subscription:", error);
    return { success: false, error: "Failed to fetch tenant subscription info" };
  }
}

/**
 * 2. Update SaaS Plan (restricted to SUPER_ADMIN direct override; tenant admins must use verified payment checkout)
 */
export async function updateTenantSaaSPlan(targetPlanId: string, targetTenantId?: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);

    if (ctx.role !== "SUPER_ADMIN") {
      return {
        success: false,
        error:
          "Self-service plan activation without verified payment is disabled. Please complete SaaS billing checkout or contact support.",
      };
    }

    const effectiveTenantId = targetTenantId || ctx.tenantId;
    if (!effectiveTenantId) {
      return { success: false, error: "Target tenant context is required" };
    }

    const plan = await prisma.saaSPlan.findUnique({
      where: { id: targetPlanId },
    });

    if (!plan || !plan.isActive) {
      return { success: false, error: "Target SaaS plan not found or inactive" };
    }

    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 30); // 30 days billing cycle

    await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
      await tx.tenant.update({
        where: { id: effectiveTenantId },
        data: {
          saasPlanId: plan.id,
          saasStatus: "ACTIVE",
          saasExpiry: expiryDate,
        },
      });
    });

    await recordAudit({
      userId: ctx.userId,
      tenantId: effectiveTenantId,
      action: "UPGRADE",
      entityType: "Tenant",
      entityId: effectiveTenantId,
      newValue: {
        planId: plan.id,
        planName: plan.name,
        price: plan.price.toString(),
      },
    });

    revalidatePath("/admin/settings");
    return {
      success: true,
      message: `Tenant subscription successfully updated to the ${plan.name} Plan!`,
    };
  } catch (error) {
    console.error("Error upgrading tenant SaaS plan:", error);
    return { success: false, error: "Failed to update subscription plan" };
  }
}
