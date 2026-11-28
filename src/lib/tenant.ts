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
 * AsyncLocalStorage tenant context and middleware-injected request headers.
 * Safe fallback during build operations or offline CLI tasks.
 */
export async function getTenantDetails(explicitTenantId?: string | null): Promise<TenantDetails> {
  let resolvedId: string | null = explicitTenantId ?? null;

  try {
    if (!resolvedId && typeof window === "undefined") {
      const { resolveTenantId } = await import("@/lib/prisma");
      resolvedId = (await resolveTenantId()) || null;
    }

    const { headers } = require("next/headers");
    const headersList = await headers();
    const headerTenantId = headersList.get("x-tenant-id") || null;

    const details: TenantDetails = {
      id: resolvedId ?? headerTenantId,
      subdomain: headersList.get("x-tenant-subdomain") || null,
      name: headersList.get("x-tenant-name") || DEFAULT_TENANT_DETAILS.name,
      logo: headersList.get("x-tenant-logo") || DEFAULT_TENANT_DETAILS.logo,
      currency: headersList.get("x-tenant-currency") || DEFAULT_TENANT_DETAILS.currency,
      locale: headersList.get("x-tenant-locale") || DEFAULT_TENANT_DETAILS.locale,
    };

    if (
      details.id &&
      details.name === DEFAULT_TENANT_DETAILS.name &&
      typeof window === "undefined"
    ) {
      const { prisma } = await import("@/lib/prisma");
      const tenant = await prisma.tenant.findUnique({
        where: { id: details.id },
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

    return details;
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
