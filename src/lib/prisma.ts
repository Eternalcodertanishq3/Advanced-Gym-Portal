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
  "waterlog",
  "recipe",
  "challenge",
  "challengeparticipant",
  "trainer",
  "receptionist",
  "admin",
  "worker",
  "plan",
  "subscription",
  "payment",
  "attendance",
  "gymclass",
  "classschedule",
  "classbooking",
  "ptsession",
  "workoutplan",
  "exercise",
  "workoutlog",
  "dietplan",
  "meal",
  "dietlog",
  "progress",
  "progressphoto",
  "goal",
  "equipment",
  "maintenancelog",
  "product",
  "sale",
  "saleitem",
  "task",
  "conversation",
  "message",
  "notification",
  "document",
  "userachievement",
  "xptransaction",
  "auditlog",
  "gymsetting",
  "testimonial",
  "visitorpass",
  "backup",
]);

// Exact model-to-relation mappings so nested filters apply `where` ONLY on to-many list relations
const TO_MANY_RELATION_MODELS: Record<string, Record<string, string>> = {
  tenant: {
    branches: "branch",
    users: "user",
    plans: "plan",
    subscriptions: "subscription",
    payments: "payment",
    attendance: "attendance",
    gymClasses: "gymclass",
    ptSessions: "ptsession",
    workoutPlans: "workoutplan",
    dietPlans: "dietplan",
    equipment: "equipment",
    products: "product",
    sales: "sale",
    tasks: "task",
    conversations: "conversation",
    notifications: "notification",
    documents: "document",
    visitorPasses: "visitorpass",
    gymSettings: "gymsetting",
    backups: "backup",
    testimonials: "testimonial",
    members: "member",
    auditLogs: "auditlog",
  },
  branch: {
    users: "user",
    classes: "gymclass",
    subscriptions: "subscription",
    payments: "payment",
    attendance: "attendance",
  },
  user: {
    notifications: "notification",
    auditLogs: "auditlog",
    attendance: "attendance",
    sentMessages: "message",
    receivedMessages: "message",
    achievements: "userachievement",
    xpTransactions: "xptransaction",
  },
  member: {
    attendance: "attendance",
    progress: "progress",
    progressPhotos: "progressphoto",
    workouts: "workoutlog",
    workoutPlans: "workoutplan",
    dietPlans: "dietplan",
    payments: "payment",
    classBookings: "classbooking",
    goals: "goal",
    messages: "message",
    documents: "document",
    notifications: "notification",
    DietLog: "dietlog",
    ptSessions: "ptsession",
    waterLogs: "waterlog",
    challengeParticipants: "challengeparticipant",
  },
  challenge: { participants: "challengeparticipant" },
  trainer: {
    members: "member",
    classes: "gymclass",
    sessions: "ptsession",
    workouts: "workoutplan",
    dietPlans: "dietplan",
    messages: "message",
  },
  worker: { tasks: "task", maintenanceLogs: "maintenancelog" },
  plan: { subscriptions: "subscription" },
  gymclass: { schedules: "classschedule" },
  classschedule: { bookings: "classbooking" },
  workoutplan: { exercises: "exercise", logs: "workoutlog" },
  dietplan: { meals: "meal", logs: "dietlog" },
  equipment: { logs: "maintenancelog" },
  product: { saleItems: "saleitem" },
  sale: { items: "saleitem" },
  conversation: { messages: "message" },
};

const TO_ONE_RELATION_MODELS: Record<string, Record<string, string>> = {
  branch: { tenant: "tenant" },
  user: {
    tenant: "tenant",
    branch: "branch",
    member: "member",
    trainer: "trainer",
    receptionist: "receptionist",
    admin: "admin",
    worker: "worker",
  },
  member: { user: "user", tenant: "tenant", subscription: "subscription", trainer: "trainer" },
  subscription: { member: "member", plan: "plan", branch: "branch", tenant: "tenant" },
  payment: { member: "member", branch: "branch", tenant: "tenant" },
  attendance: { member: "member", user: "user", branch: "branch", tenant: "tenant" },
  gymclass: { trainer: "trainer", branch: "branch", tenant: "tenant" },
  classschedule: { class: "gymclass", tenant: "tenant" },
  classbooking: { schedule: "classschedule", member: "member", tenant: "tenant" },
  ptsession: { trainer: "trainer", member: "member", tenant: "tenant" },
  workoutplan: { trainer: "trainer", member: "member", tenant: "tenant" },
  exercise: { workout: "workoutplan", tenant: "tenant" },
  workoutlog: { member: "member", workoutPlan: "workoutplan", tenant: "tenant" },
  dietplan: { trainer: "trainer", member: "member", tenant: "tenant" },
  meal: { dietPlan: "dietplan", tenant: "tenant" },
  dietlog: { member: "member", dietPlan: "dietplan", tenant: "tenant" },
  maintenancelog: { equipment: "equipment", worker: "worker", tenant: "tenant" },
  saleitem: { sale: "sale", product: "product", tenant: "tenant" },
  task: { worker: "worker", tenant: "tenant" },
  message: {
    conversation: "conversation",
    sender: "user",
    receiver: "user",
    Member: "member",
    Trainer: "trainer",
    tenant: "tenant",
  },
  notification: { user: "user", member: "member", tenant: "tenant" },
  document: { member: "member", tenant: "tenant" },
  auditlog: { user: "user", tenant: "tenant" },
};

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
 * Only accepts `x-tenant-id` header when paired with a valid HMAC-SHA256 `x-tenant-sig`.
 */
export async function resolveTenantId(): Promise<string | undefined> {
  const store = tenantStorage?.getStore();
  if (store?.bypass) return undefined;
  if (store?.tenantId) return store.tenantId;

  const internalSecret = process.env.INTERNAL_TENANT_SECRET || process.env.NEXTAUTH_SECRET;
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

function applyNestedRelationFilters(
  parentModel: string,
  node: any,
  tenantId: string | undefined,
  depth = 0,
) {
  if (!node || typeof node !== "object" || depth > 5) return;
  const parentKey = parentModel.toLowerCase();
  const toManyMap = TO_MANY_RELATION_MODELS[parentKey] || {};
  const toOneMap = TO_ONE_RELATION_MODELS[parentKey] || {};

  for (const relKey of Object.keys(node)) {
    const relVal = node[relKey];
    if (!relVal) continue;

    const toManyTarget = toManyMap[relKey];
    if (toManyTarget) {
      const needsTenant = Boolean(tenantId && TENANT_SCOPED_MODELS.has(toManyTarget));
      const needsSoftDelete = SOFT_DELETE_MODELS.has(toManyTarget);

      if (relVal === true) {
        if (needsTenant || needsSoftDelete) {
          node[relKey] = {
            where: {
              ...(needsTenant ? { tenantId } : {}),
              ...(needsSoftDelete ? { deletedAt: null } : {}),
            },
          };
        }
      } else if (typeof relVal === "object") {
        const cloned = { ...relVal };
        if (needsTenant || needsSoftDelete) {
          cloned.where = {
            ...(cloned.where || {}),
            ...(needsTenant ? { tenantId } : {}),
            ...(needsSoftDelete ? { deletedAt: null } : {}),
          };
        }
        if (cloned.include) {
          cloned.include = { ...cloned.include };
          applyNestedRelationFilters(toManyTarget, cloned.include, tenantId, depth + 1);
        }
        if (cloned.select) {
          cloned.select = { ...cloned.select };
          applyNestedRelationFilters(toManyTarget, cloned.select, tenantId, depth + 1);
        }
        node[relKey] = cloned;
      }
      continue;
    }

    const toOneTarget = toOneMap[relKey];
    if (toOneTarget && typeof relVal === "object") {
      const cloned = { ...relVal };
      if (cloned.include) {
        cloned.include = { ...cloned.include };
        applyNestedRelationFilters(toOneTarget, cloned.include, tenantId, depth + 1);
      }
      if (cloned.select) {
        cloned.select = { ...cloned.select };
        applyNestedRelationFilters(toOneTarget, cloned.select, tenantId, depth + 1);
      }
      node[relKey] = cloned;
    }
  }
}

async function applyReadFilters(model: string, args: any) {
  const normalized = model.toLowerCase();
  const tenantId = await resolveTenantId();
  args.where = args.where ? { ...args.where } : {};

  // Unconditionally enforce tenantId when tenant context is active (prevents explicit override)
  if (tenantId && TENANT_SCOPED_MODELS.has(normalized)) {
    args.where.tenantId = tenantId;
  }

  if (SOFT_DELETE_MODELS.has(normalized)) {
    args.where.deletedAt = null;
  }

  if (args.include) {
    args.include = { ...args.include };
    applyNestedRelationFilters(normalized, args.include, tenantId);
  }
  if (args.select) {
    args.select = { ...args.select };
    applyNestedRelationFilters(normalized, args.select, tenantId);
  }
}

function isRecordAllowed(record: any, model: string, tenantId: string | undefined): boolean {
  if (!record) return false;
  const normalized = model.toLowerCase();
  if (tenantId && TENANT_SCOPED_MODELS.has(normalized)) {
    if (record.tenantId !== tenantId) {
      return false;
    }
  }
  if (SOFT_DELETE_MODELS.has(normalized)) {
    if (record.deletedAt !== null && record.deletedAt !== undefined) {
      return false;
    }
  }
  return true;
}

async function runScopedFindUnique<TResult>(
  model: string,
  args: any,
  query: (a: any) => Promise<TResult>,
  throwOnDenied: boolean,
): Promise<TResult> {
  const normalized = model.toLowerCase();
  const tenantId = await resolveTenantId();
  const needsTenantCheck = Boolean(tenantId && TENANT_SCOPED_MODELS.has(normalized));
  const needsSoftDeleteCheck = SOFT_DELETE_MODELS.has(normalized);

  const clonedArgs = { ...args };
  if (clonedArgs.include) {
    clonedArgs.include = { ...clonedArgs.include };
    applyNestedRelationFilters(normalized, clonedArgs.include, tenantId);
  }

  let hadSelect = false;
  let hadTenantId = false;
  let hadDeletedAt = false;

  if (clonedArgs.select) {
    hadSelect = true;
    hadTenantId = Boolean(clonedArgs.select.tenantId);
    hadDeletedAt = Boolean(clonedArgs.select.deletedAt);
    clonedArgs.select = { ...clonedArgs.select };
    applyNestedRelationFilters(normalized, clonedArgs.select, tenantId);
    if (needsTenantCheck) clonedArgs.select.tenantId = true;
    if (needsSoftDeleteCheck) clonedArgs.select.deletedAt = true;
  }

  const result = (await query(clonedArgs)) as any;
  if (!result) {
    if (throwOnDenied) throw new Error(`No ${model} found`);
    return null as unknown as TResult;
  }

  if (!isRecordAllowed(result, model, tenantId)) {
    if (throwOnDenied) throw new Error(`No ${model} found`);
    return null as unknown as TResult;
  }

  if (hadSelect) {
    const sanitized = { ...result };
    if (needsTenantCheck && !hadTenantId) delete sanitized.tenantId;
    if (needsSoftDeleteCheck && !hadDeletedAt) delete sanitized.deletedAt;
    return sanitized as TResult;
  }

  return result as TResult;
}

function forceTenantData(data: any, tenantId: string | undefined, normalizedModel: string) {
  if (!tenantId || !TENANT_SCOPED_MODELS.has(normalizedModel) || !data) return data;
  return { ...data, tenantId };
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
          return runScopedFindUnique(model, args, query, false);
        },
        async findUniqueOrThrow({ model, args, query }) {
          return runScopedFindUnique(model, args, query, true);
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
            const tenantId = await resolveTenantId();
            const delegate = (client as any)[toDelegateKey(model)];
            const rawArgs = args as any;
            const hadSelect = Boolean(rawArgs.select);
            const hadId = Boolean(rawArgs.select?.id);
            const selectWithId = hadSelect ? { ...rawArgs.select, id: true } : undefined;
            const existing = await delegate.findFirst({
              where: rawArgs.where,
              ...(selectWithId ? { select: selectWithId } : {}),
              ...(rawArgs.include ? { include: rawArgs.include } : {}),
            });
            if (!existing) {
              throw new Error(`Record to delete not found in ${model}`);
            }
            const deletedAt = new Date();
            const updateWhere: Record<string, any> = {
              id: existing.id,
              deletedAt: null,
            };
            if (tenantId && TENANT_SCOPED_MODELS.has(normalized)) {
              updateWhere.tenantId = tenantId;
            }
            await delegate.updateMany({
              where: updateWhere,
              data: { deletedAt },
            });
            const out = { ...existing, deletedAt };
            if (hadSelect && !hadId) delete out.id;
            return out;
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
          args.data = forceTenantData(args.data, tenantId, model.toLowerCase());
          return query(args);
        },
        async createMany({ model, args, query }) {
          const tenantId = await resolveTenantId();
          const normalized = model.toLowerCase();
          if (tenantId && TENANT_SCOPED_MODELS.has(normalized)) {
            if (Array.isArray(args.data)) {
              args.data = args.data.map((item: any) =>
                forceTenantData(item, tenantId, normalized),
              ) as any;
            } else {
              args.data = forceTenantData(args.data, tenantId, normalized);
            }
          }
          return query(args);
        },
        async upsert({ model, args, query }) {
          const tenantId = await resolveTenantId();
          const normalized = model.toLowerCase();
          const needsTenantCheck = Boolean(tenantId && TENANT_SCOPED_MODELS.has(normalized));
          const needsSoftDeleteCheck = SOFT_DELETE_MODELS.has(normalized);

          if (needsTenantCheck || needsSoftDeleteCheck) {
            const delegate = (client as any)[toDelegateKey(model)];
            const existing = await delegate.findUnique({
              where: args.where,
              select: {
                ...(needsTenantCheck ? { tenantId: true } : {}),
                ...(needsSoftDeleteCheck ? { deletedAt: true } : {}),
              },
            });
            if (existing && !isRecordAllowed(existing, model, tenantId)) {
              throw new Error(
                `Forbidden: Cross-tenant or deleted record upsert denied in ${model}`,
              );
            }
          }

          if (needsTenantCheck) {
            args.create = forceTenantData(args.create, tenantId, normalized);
            args.update = forceTenantData(args.update, tenantId, normalized);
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
