import { Prisma, PrismaClient } from "@prisma/client";
import type { AsyncLocalStorage as AsyncLocalStorageType } from "async_hooks";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Prisma Client Singleton with Multi-Tenancy
// ═══════════════════════════════════════════════════════════════

export interface TenantStorageContext {
  tenantId?: string;
  bypass?: boolean;
}

export const tenantStorage =
  typeof window === "undefined"
    ? new (require("async_hooks")
        .AsyncLocalStorage as typeof AsyncLocalStorageType)<TenantStorageContext>()
    : (null as any);

const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof createPrismaClient> | undefined;
};

const SOFT_DELETE_MODELS = new Set([
  "user",
  "member",
  "payment",
  "subscription",
  "attendance",
  "message",
  "document",
]);

const TENANT_SCOPED_MODELS = new Set([
  "branch",
  "user",
  "member",
  "plan",
  "subscription",
  "payment",
  "attendance",
  "gymclass",
  "ptsession",
  "workoutplan",
  "dietplan",
  "equipment",
  "product",
  "sale",
  "task",
  "conversation",
  "notification",
  "document",
  "visitorpass",
  "gymsetting",
  "backup",
  "testimonial",
  "auditlog",
]);

function toDelegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * Executes an async callback inside an explicit AsyncLocalStorage tenant scope.
 */
export async function runWithTenantContext<T>(
  ctx: TenantStorageContext,
  fn: () => Promise<T>,
): Promise<T> {
  if (!tenantStorage) return fn();
  return tenantStorage.run(ctx, fn);
}

/**
 * Resolves the active tenant ID from verified AsyncLocalStorage context.
 * Never trusts spoofable raw client `x-tenant-id` headers on API/unverified requests.
 */
export async function resolveTenantId(): Promise<string | undefined> {
  const store = tenantStorage?.getStore();
  if (store?.bypass) return undefined;
  if (store?.tenantId) return store.tenantId;

  // Only accept middleware-injected x-tenant-id when paired with a verified internal HMAC signature
  const internalSecret = process.env.INTERNAL_TENANT_SECRET;
  if (internalSecret) {
    try {
      const { headers } = require("next/headers");
      const headersList = await headers();
      const headerTenantId = headersList.get("x-tenant-id");
      const headerSig = headersList.get("x-tenant-sig");
      if (headerTenantId && headerSig) {
        const crypto = require("crypto");
        const expected = crypto
          .createHmac("sha256", internalSecret)
          .update(headerTenantId)
          .digest("hex");
        const a = Buffer.from(expected, "utf8");
        const b = Buffer.from(headerSig, "utf8");
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          return headerTenantId;
        }
      }
    } catch {
      // Safe fallback outside Next.js request context (builds, CLI scripts)
    }
  }

  return undefined;
}

async function applyReadFilters(model: string, args: any) {
  const normalized = model.toLowerCase();
  const tenantId = await resolveTenantId();
  args.where = args.where ? { ...args.where } : {};

  if (tenantId && TENANT_SCOPED_MODELS.has(normalized) && args.where.tenantId === undefined) {
    args.where.tenantId = tenantId;
  }

  if (SOFT_DELETE_MODELS.has(normalized) && args.where.deletedAt === undefined) {
    args.where.deletedAt = null;
  }
}

function isRecordAllowed(record: any, model: string, tenantId: string | undefined): boolean {
  if (!record) return false;
  const normalized = model.toLowerCase();
  if (tenantId && TENANT_SCOPED_MODELS.has(normalized)) {
    if (record.tenantId !== undefined && record.tenantId !== tenantId) {
      return false;
    }
  }
  if (SOFT_DELETE_MODELS.has(normalized)) {
    if (record.deletedAt !== undefined && record.deletedAt !== null) {
      return false;
    }
  }
  return true;
}

function createPrismaClient() {
  const dbUrl = process.env.DATABASE_URL || "";
  if (
    process.env.NODE_ENV === "production" &&
    dbUrl &&
    !dbUrl.includes("pgbouncer=true") &&
    !dbUrl.includes("prisma-accelerate")
  ) {
    console.warn(
      "[Prisma] DATABASE_URL is missing '?pgbouncer=true'. Configure PgBouncer transaction pooling for serverless/high-concurrency safety.",
    );
  }

  const logLevels: Prisma.LogLevel[] =
    process.env.PRISMA_LOG_QUERIES === "true"
      ? ["query", "warn", "error"]
      : process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"];

  const client = new PrismaClient({
    log: logLevels,
  });

  return client.$extends({
    query: {
      $allModels: {
        async findMany({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async findFirst({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async findFirstOrThrow({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async findUnique({ model, args, query }) {
          const tenantId = await resolveTenantId();
          const result = await query(args);
          if (!result) return null;
          return isRecordAllowed(result, model, tenantId) ? result : null;
        },
        async findUniqueOrThrow({ model, args, query }) {
          const tenantId = await resolveTenantId();
          const result = await query(args);
          if (!isRecordAllowed(result, model, tenantId)) {
            throw new Error(`No ${model} found`);
          }
          return result;
        },
        async count({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async aggregate({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async groupBy({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async update({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async updateMany({ model, args, query }) {
          await applyReadFilters(model, args);
          return query(args);
        },
        async delete({ model, args, query }) {
          await applyReadFilters(model, args);
          const normalized = model.toLowerCase();
          if (SOFT_DELETE_MODELS.has(normalized)) {
            const delegate = (client as any)[toDelegateKey(model)];
            return delegate.update({
              where: args.where,
              data: { deletedAt: new Date() },
            });
          }
          return query(args);
        },
        async deleteMany({ model, args, query }) {
          await applyReadFilters(model, args);
          const normalized = model.toLowerCase();
          if (SOFT_DELETE_MODELS.has(normalized)) {
            const delegate = (client as any)[toDelegateKey(model)];
            return delegate.updateMany({
              where: args.where,
              data: { deletedAt: new Date() },
            });
          }
          return query(args);
        },
        async create({ model, args, query }) {
          const tenantId = await resolveTenantId();
          if (tenantId && TENANT_SCOPED_MODELS.has(model.toLowerCase())) {
            const data = args.data as Record<string, any>;
            if (data.tenantId === undefined) {
              args.data = { ...data, tenantId } as any;
            }
          }
          return query(args);
        },
        async createMany({ model, args, query }) {
          const tenantId = await resolveTenantId();
          if (tenantId && TENANT_SCOPED_MODELS.has(model.toLowerCase())) {
            if (Array.isArray(args.data)) {
              args.data = args.data.map((item: any) =>
                item.tenantId === undefined ? { ...item, tenantId } : item,
              ) as any;
            } else if (args.data && (args.data as any).tenantId === undefined) {
              args.data = { ...(args.data as any), tenantId } as any;
            }
          }
          return query(args);
        },
        async upsert({ model, args, query }) {
          const tenantId = await resolveTenantId();
          if (tenantId && TENANT_SCOPED_MODELS.has(model.toLowerCase())) {
            const createData = args.create as Record<string, any>;
            const updateData = args.update as Record<string, any>;
            if (createData && createData.tenantId === undefined) {
              args.create = { ...createData, tenantId } as any;
            }
            if (updateData && updateData.tenantId === undefined) {
              args.update = { ...updateData, tenantId } as any;
            }
          }
          return query(args);
        },
      },
    },
  });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

export default prisma;
