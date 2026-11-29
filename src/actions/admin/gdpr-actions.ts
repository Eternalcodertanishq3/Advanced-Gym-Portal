"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import crypto from "crypto";
import { revalidatePath } from "next/cache";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — GDPR / DPDP Compliance & Data Lifecycle Engine
// Right-to-be-Forgotten PII anonymization & 1-click Data Portability Export
// ═══════════════════════════════════════════════════════════════

/**
 * 1-Click Data Portability Export: Exports all personal records for a member
 */
export async function exportMemberData(memberId: string) {
  try {
    const ctx = await requireActionContext(["MEMBER", "ADMIN", "SUPER_ADMIN"]);

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findUnique({
        where: { id: memberId },
        include: {
          user: {
            select: {
              id: true,
              tenantId: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              role: true,
              status: true,
              createdAt: true,
            },
          },
          subscription: {
            include: { plan: true },
          },
          payments: {
            orderBy: { createdAt: "desc" },
            take: 100,
          },
          attendance: {
            take: 100,
            orderBy: { date: "desc" },
          },
          classBookings: {
            include: { schedule: { include: { class: true } } },
            take: 100,
          },
          dietPlans: true,
          workoutPlans: true,
        },
      }),
    );

    if (!member) return { success: false, error: "Member profile not found" };

    const isOwner = member.userId === ctx.userId;
    const isAdmin = ctx.role === "ADMIN" || ctx.role === "SUPER_ADMIN";
    if (!isOwner && !isAdmin) {
      return { success: false, error: "Unauthorized access" };
    }
    if (
      ctx.role !== "SUPER_ADMIN" &&
      member.tenantId !== ctx.tenantId &&
      member.user.tenantId !== ctx.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant export denied" };
    }

    return {
      success: true,
      data: serializeData({
        exportedAt: new Date().toISOString(),
        complianceStandard: "GDPR / DPDP Article 20 (Right to Data Portability)",
        profile: member,
      }),
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to export member data",
    };
  }
}

/**
 * Right-to-be-Forgotten: Irreversibly scrubs PII while preserving financial totals for accounting
 */
export async function anonymizeMemberData(memberId: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: {
          id: memberId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              tenantId: true,
            },
          },
        },
      });

      if (!member) throw new Error("Member not found");

      // Generate irreversible pseudorandom hash token
      const anonymizedToken = crypto.randomBytes(8).toString("hex");
      const anonymizedEmail = `deleted.user.${anonymizedToken}@anonymized.local`;
      const anonymizedPhone = `+00${Date.now().toString().slice(-8)}`;

      // 1. Scrub User PII
      await tx.user.update({
        where: { id: member.userId },
        data: {
          firstName: "Anonymized",
          lastName: "User",
          email: anonymizedEmail,
          phone: anonymizedPhone,
          avatar: null,
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      // 2. Scrub Member PII & notes
      const updatedMember = await tx.member.update({
        where: { id: memberId },
        data: {
          address: null,
          emergencyContact: null,
          dateOfBirth: null,
          notes: null,
          city: null,
          state: null,
          pincode: null,
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      // 3. Record Audit Log for regulatory compliance
      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId: member.tenantId || tenantId,
          action: "DELETE",
          entityType: "MEMBER_GDPR_ERASURE",
          entityId: memberId,
          newValue: { status: "ANONYMIZED", scrubbedAt: new Date().toISOString() },
        },
      });

      return updatedMember;
    });

    revalidatePath("/admin/members");
    revalidatePath("/super-admin/audit-logs");

    return {
      success: true,
      message: "Member personal data has been irreversibly scrubbed and anonymized.",
      data: serializeData(result),
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to anonymize member data",
    };
  }
}

/**
 * 1-Click Tenant Data Export for Gym Owners
 */
export async function exportTenantData(tenantId: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    if (ctx.role !== "SUPER_ADMIN" && ctx.tenantId !== tenantId) {
      return { success: false, error: "Unauthorized" };
    }

    const tenant = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.tenant.findUnique({
        where: { id: tenantId },
        include: {
          branches: true,
          plans: true,
          _count: {
            select: {
              users: true,
              payments: true,
              attendance: true,
            },
          },
        },
      }),
    );

    if (!tenant) return { success: false, error: "Tenant not found" };

    return {
      success: true,
      data: serializeData({
        exportedAt: new Date().toISOString(),
        tenant,
      }),
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to export tenant data",
    };
  }
}
