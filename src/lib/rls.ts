import { prisma, runWithTenantContext } from "@/lib/prisma";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — PostgreSQL RLS Database Session Helper
// Injects 'app.current_tenant_id' into the PostgreSQL connection session
// ═══════════════════════════════════════════════════════════════

export type TenantTransactionClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

/**
 * Executes a database operation within a dedicated PostgreSQL transaction configured with tenant RLS.
 * Uses parameterized set_config (local=true) and binds AsyncLocalStorage tenant context.
 *
 * FAIL-CLOSED: Throws if tenantId is missing. Only explicit "SUPER_ADMIN_BYPASS" is allowed.
 *
 * @param tenantId The tenant ID to scope the database session to, or "SUPER_ADMIN_BYPASS"
 * @param callback The transactional database queries to run under this tenant scope
 */
export async function withTenantRLS<T>(
  tenantId: string | undefined | null,
  callback: (tx: TenantTransactionClient) => Promise<T>,
  options?: { maxWaitMs?: number; timeoutMs?: number },
): Promise<T> {
  if (!tenantId) {
    throw new Error(
      "TENANT_CONTEXT_MISSING: tenantId is required for all tenant-scoped database operations. " +
        "Ensure the user session carries a valid tenantId.",
    );
  }

  const isBypass = tenantId === "SUPER_ADMIN_BYPASS";

  return runWithTenantContext(isBypass ? { bypass: true } : { tenantId }, () =>
    prisma.$transaction(
      async (tx) => {
        // 100% Parameterized session variable injection (local scope: true -> auto-cleared on commit/rollback)
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
        return callback(tx as unknown as TenantTransactionClient);
      },
      {
        maxWait: options?.maxWaitMs ?? 5000,
        timeout: options?.timeoutMs ?? 10000,
      },
    ),
  );
}

export default withTenantRLS;
