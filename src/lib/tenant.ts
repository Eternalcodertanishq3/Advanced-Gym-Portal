// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Dynamic Tenant Details Helper
// ═══════════════════════════════════════════════════════════════

export interface TenantDetails {
  id: string | null;
  subdomain: string | null;
  name: string;
  logo: string;
  currency: string;
  locale: string;
}

const DEFAULT_TENANT_DETAILS: TenantDetails = {
  id: null,
  subdomain: null,
  name: "GymFlow SaaS",
  logo: "/logo.png",
  currency: "INR",
  locale: "en-IN",
};

/**
 * Resolves the active Tenant's metadata dynamically on the server from
 * verified AsyncLocalStorage / HMAC-signed tenant context or authenticated session.
 * Never trusts raw unverified `x-tenant-id` headers.
 */
export async function getTenantDetails(explicitTenantId?: string | null): Promise<TenantDetails> {
  let resolvedId: string | null = explicitTenantId ?? null;

  try {
    if (!resolvedId && typeof window === "undefined") {
      const { resolveTenantId } = await import("@/lib/prisma");
      resolvedId = (await resolveTenantId()) || null;
    }

    if (!resolvedId && typeof window === "undefined") {
      try {
        const { auth } = await import("@/auth");
        const session = await auth();
        resolvedId = session?.user?.tenantId ?? null;
      } catch {
        // Safe fallback outside auth/request context
      }
    }

    if (resolvedId && typeof window === "undefined") {
      const { prisma } = await import("@/lib/prisma");
      const tenant = await prisma.tenant.findUnique({
        where: { id: resolvedId },
        select: { id: true, subdomain: true, name: true, logo: true, currency: true, locale: true },
      });
      if (tenant) {
        return {
          id: tenant.id,
          subdomain: tenant.subdomain,
          name: tenant.name,
          logo: tenant.logo || DEFAULT_TENANT_DETAILS.logo,
          currency: tenant.currency,
          locale: tenant.locale,
        };
      }
    }

    return {
      ...DEFAULT_TENANT_DETAILS,
      id: resolvedId,
    };
  } catch {
    return {
      ...DEFAULT_TENANT_DETAILS,
      id: resolvedId,
    };
  }
}

/**
 * Synchronous fallback resolver for client bundles and formatting libraries.
 * Merges optional caller-provided tenant overrides (e.g. from session or SSR props)
 * with safe defaults. Guaranteed zero-dependency for Client Components.
 */
export function getTenantDetailsSync(overrides?: Partial<TenantDetails>): TenantDetails {
  return {
    id: overrides?.id ?? DEFAULT_TENANT_DETAILS.id,
    subdomain: overrides?.subdomain ?? DEFAULT_TENANT_DETAILS.subdomain,
    name: overrides?.name ?? DEFAULT_TENANT_DETAILS.name,
    logo: overrides?.logo ?? DEFAULT_TENANT_DETAILS.logo,
    currency: overrides?.currency ?? DEFAULT_TENANT_DETAILS.currency,
    locale: overrides?.locale ?? DEFAULT_TENANT_DETAILS.locale,
  };
}
