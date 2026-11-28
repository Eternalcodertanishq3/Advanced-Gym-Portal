import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Shared Tenant Ownership Guard
// Extracts and validates live tenant context from the authenticated session.
// ═══════════════════════════════════════════════════════════════

/**
 * Extracts and validates tenant context from the current session against live DB state.
 * Throws if unauthenticated, inactive/suspended, or missing tenant association
 * (unless SUPER_ADMIN, who operates cross-tenant).
 */
export async function requireTenantContext() {
  const session = await auth();
  if (!session?.user?.id) {
    throw new Error("Unauthorized: No active session");
  }

  const liveUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      role: true,
      status: true,
      deletedAt: true,
      tenantId: true,
      branchId: true,
      tenant: {
        select: { id: true, isActive: true, saasStatus: true },
      },
    },
  });

  if (!liveUser || liveUser.deletedAt || liveUser.status !== "ACTIVE") {
    throw new Error("Unauthorized: User account is inactive or suspended");
  }

  if (liveUser.role !== "SUPER_ADMIN") {
    if (!liveUser.tenantId) {
      throw new Error(
        "TENANT_CONTEXT_MISSING: No tenant associated with this session. " +
          "The user must belong to a tenant to perform this action.",
      );
    }
    if (
      liveUser.tenant &&
      (!liveUser.tenant.isActive ||
        liveUser.tenant.saasStatus === "SUSPENDED" ||
        liveUser.tenant.saasStatus === "EXPIRED")
    ) {
      throw new Error("Tenant subscription suspended or expired.");
    }
  }

  return {
    session,
    user: liveUser,
    tenantId: liveUser.tenantId,
    branchId: liveUser.branchId,
  };
}

/**
 * Lighter variant: requires authenticated active user, allows null tenantId for SUPER_ADMIN.
 */
export async function requireAuthContext() {
  const session = await auth();
  if (!session?.user?.id) {
    throw new Error("Unauthorized: No active session");
  }
  return {
    session,
    tenantId: session.user.tenantId,
    branchId: session.user.branchId,
  };
}
