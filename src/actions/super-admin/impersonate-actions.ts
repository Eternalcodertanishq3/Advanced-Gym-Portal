"use server";

import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import {
  recordAudit,
  verifyActiveSession,
  signHmacToken,
  verifyHmacToken,
} from "@/lib/action-utils";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Admin Impersonation Actions
 * ═══════════════════════════════════════════════════════════════
 */

export async function impersonateUser(targetUserId: string) {
  let actor: Awaited<ReturnType<typeof verifyActiveSession>>;
  try {
    actor = await verifyActiveSession();
  } catch {
    return { success: false, error: "Unauthorized: Access Denied" };
  }

  if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN") {
    return { success: false, error: "Unauthorized: Access Denied" };
  }

  if (!targetUserId || typeof targetUserId !== "string") {
    return { success: false, error: "Invalid target user ID" };
  }

  // Prevent self-impersonation
  if (actor.id === targetUserId) {
    return { success: false, error: "Cannot impersonate yourself" };
  }

  try {
    const target = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        role: true,
        tenantId: true,
        status: true,
        deletedAt: true,
      },
    });

    if (!target || target.deletedAt || target.status !== "ACTIVE") {
      return { success: false, error: "Target user not found or inactive" };
    }

    // Tenant & privilege boundary check: ADMIN may only impersonate lower roles within their own tenant
    if (actor.role === "ADMIN") {
      if (!actor.tenantId || target.tenantId !== actor.tenantId) {
        return { success: false, error: "Forbidden: Cross-tenant impersonation is denied" };
      }
      if (target.role === "SUPER_ADMIN" || target.role === "ADMIN") {
        return {
          success: false,
          error: "Forbidden: Cannot impersonate Super Admin or Admin accounts",
        };
      }
    }

    const signedToken = signHmacToken(
      { targetUserId: target.id, impersonatorId: actor.id, targetRole: target.role },
      "impersonation",
      60 * 60 * 2 * 1000, // 2 hours
    );

    const cookieStore = await cookies();
    cookieStore.set("impersonated_user_id", signedToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 2, // 2 hours
      path: "/",
    });

    // Record audit log scoped to actor's tenant
    await recordAudit({
      userId: actor.id,
      tenantId: actor.tenantId,
      action: "UPDATE",
      entityType: "USER",
      entityId: target.id,
      newValue: { impersonation: "START", actorRole: actor.role },
    });

    return { success: true };
  } catch (error: unknown) {
    console.error("Impersonation failed:", error);
    return { success: false, error: "Failed to start impersonation session" };
  }
}

export async function stopImpersonating() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get("impersonated_user_id")?.value;

  cookieStore.delete("impersonated_user_id");

  if (rawToken) {
    const verified = verifyHmacToken<{ targetUserId: string; impersonatorId: string }>(
      rawToken,
      "impersonation",
    );
    if (verified) {
      await recordAudit({
        userId: verified.impersonatorId,
        action: "UPDATE",
        entityType: "USER",
        entityId: verified.targetUserId,
        newValue: { impersonation: "STOP" },
      });
    }
  }

  return { success: true };
}
