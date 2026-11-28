import { auth } from "@/auth";
import { prisma, resolveTenantId } from "@/lib/prisma";
import { LogAction } from "@prisma/client";
import { headers } from "next/headers";
import crypto from "crypto";

const globalForSigning = globalThis as unknown as {
  devFallbackHmacSecret?: string;
};

/**
 * Derives a purpose-scoped HMAC signing key from server secret material.
 * Fails closed in production if no AUTH_SECRET / NEXTAUTH_SECRET is configured.
 */
export function getServerSigningSecret(purpose: string): string {
  const baseSecret =
    process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || process.env.INTERNAL_API_SECRET;

  if (!baseSecret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("CRITICAL: AUTH_SECRET or NEXTAUTH_SECRET must be set in production.");
    }
    if (!globalForSigning.devFallbackHmacSecret) {
      globalForSigning.devFallbackHmacSecret = crypto.randomBytes(32).toString("hex");
    }
    return crypto
      .createHmac("sha256", globalForSigning.devFallbackHmacSecret)
      .update(purpose)
      .digest("hex");
  }

  return crypto.createHmac("sha256", baseSecret).update(purpose).digest("hex");
}

export function signHmacToken<T extends Record<string, unknown>>(
  payload: T,
  purpose: string,
  ttlMs: number,
): string {
  const secret = getServerSigningSecret(purpose);
  const fullPayload = { ...payload, exp: Date.now() + ttlMs };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyHmacToken<T extends Record<string, unknown>>(
  token: string | undefined | null,
  purpose: string,
): (T & { exp: number }) | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const secret = getServerSigningSecret(purpose);
    const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
    const sigBuf = Buffer.from(sig, "utf8");
    const expBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T & {
      exp?: number;
    };
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Date.now()) {
      return null;
    }
    return parsed as T & { exp: number };
  } catch {
    return null;
  }
}

/**
 * 🔒 GYMFLOW — Live Session & Privilege Verifier
 * Prevents privilege de-sync and stale JWT exploitation by verifying
 * active user status and tenant operational status in the database.
 */
export async function verifyActiveSession() {
  const session = await auth();

  if (!session?.user?.id) {
    throw new Error("Unauthorized: Authentication required.");
  }

  // If impersonating, verify the original impersonator is still active and privileged
  if (session.user.impersonatorId) {
    const impersonator = await prisma.user.findUnique({
      where: { id: session.user.impersonatorId },
      select: { id: true, role: true, status: true, deletedAt: true, tenantId: true },
    });
    if (
      !impersonator ||
      impersonator.deletedAt ||
      impersonator.status !== "ACTIVE" ||
      (impersonator.role !== "SUPER_ADMIN" && impersonator.role !== "ADMIN")
    ) {
      throw new Error("Unauthorized: Impersonator session is no longer valid.");
    }
  }

  const liveUser = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      role: true,
      status: true,
      branchId: true,
      deletedAt: true,
      tenantId: true,
      tenant: {
        select: {
          id: true,
          isActive: true,
          saasStatus: true,
        },
      },
    },
  });

  if (!liveUser || liveUser.deletedAt || liveUser.status !== "ACTIVE") {
    throw new Error("Unauthorized: User account is inactive or has been suspended.");
  }

  // Super Admin can access even during tenant subscription hold
  if (liveUser.role !== "SUPER_ADMIN" && liveUser.tenant) {
    if (!liveUser.tenant.isActive || liveUser.tenant.saasStatus === "SUSPENDED") {
      throw new Error("Tenant subscription suspended. Please contact gym administrator.");
    }
  }

  return liveUser;
}

/**
 * 🦅 EAGLE GYM — Server Action Protection
 * Ensures the user is authenticated, active in the database, and has the SUPER_ADMIN role.
 * Returns the verified user or throws an error.
 */
export async function ensureSuperAdmin() {
  const liveUser = await verifyActiveSession();

  if (liveUser.role !== "SUPER_ADMIN") {
    throw new Error("Unauthorized: Super Admin access required.");
  }

  return liveUser;
}

/**
 * 🏢 EAGLE GYM — Branch Context Resolver
 * Returns the branchId if the user is an ADMIN/Staff, or null if SUPER_ADMIN.
 * Verifies live database status to protect against stale JWT permissions.
 */
export async function getBranchContext() {
  const liveUser = await verifyActiveSession();

  // Super Admin sees everything
  if (liveUser.role === "SUPER_ADMIN") {
    return { branchId: null, role: liveUser.role, user: liveUser };
  }

  // Branch Admins and Staff see only their branch
  if (
    liveUser.role === "ADMIN" ||
    liveUser.role === "MANAGER" ||
    liveUser.role === "RECEPTIONIST" ||
    liveUser.role === "TRAINER" ||
    liveUser.role === "WORKER"
  ) {
    if (!liveUser.branchId) {
      console.warn(`Staff user ${liveUser.id} has no branchId assigned.`);
    }
    return { branchId: liveUser.branchId, role: liveUser.role, user: liveUser };
  }

  throw new Error("Unauthorized: Management role required.");
}

/**
 * 📝 EAGLE GYM — Audit Logger
 * Records sensitive administrative actions to the database.
 */
export async function recordAudit({
  userId,
  tenantId,
  action,
  entityType,
  entityId,
  oldValue,
  newValue,
}: {
  userId: string;
  tenantId?: string | null;
  action: LogAction;
  entityType: string;
  entityId?: string;
  oldValue?: any;
  newValue?: any;
}) {
  try {
    const headersList = await headers();
    const ipAddress = headersList.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const userAgent = headersList.get("user-agent") || "unknown";
    const resolvedTenantId = tenantId ?? (await resolveTenantId()) ?? null;

    await prisma.auditLog.create({
      data: {
        userId,
        tenantId: resolvedTenantId,
        action,
        entityType,
        entityId,
        oldValue: oldValue ? JSON.parse(JSON.stringify(oldValue)) : undefined,
        newValue: newValue ? JSON.parse(JSON.stringify(newValue)) : undefined,
        ipAddress,
        userAgent,
      },
    });
  } catch (error) {
    console.error("Failed to record audit log:", error);
    // We don't throw here to avoid failing the main action if logging fails,
    // but in a high-security app, you might want to.
  }
}

/**
 * 🔒 GYMFLOW — Emergency Lock Check
 * Throws an error if emergency lock is active and the user is not an Admin/Super Admin.
 */
export async function checkEmergencyLock() {
  const session = await auth();

  // Admins and Super Admins can bypass emergency lock to do corrections
  if (session?.user?.role === "SUPER_ADMIN" || session?.user?.role === "ADMIN") {
    return;
  }

  const tenantId = session?.user?.tenantId || (await resolveTenantId());
  if (!tenantId) {
    return;
  }

  const lockSetting = await prisma.gymSetting.findUnique({
    where: { key_tenantId: { key: "emergency_lock", tenantId } },
  });
  if (lockSetting && lockSetting.value === true) {
    throw new Error("System is currently under emergency lock. Operations are suspended.");
  }
}
