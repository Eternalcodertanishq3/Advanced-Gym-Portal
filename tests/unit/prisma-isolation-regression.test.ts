// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Prisma Extension Isolation Regression Tests (#56)
// ═══════════════════════════════════════════════════════════════

const mockDelegateUpdateMany = jest.fn();
const mockDelegateFindUnique = jest.fn();

jest.mock("next/headers", () => ({
  headers: jest.fn(async () => new Headers()),
}));

jest.mock("@prisma/client", () => {
  class MockPrismaClient {
    member = {
      findUnique: (...args: any[]) => mockDelegateFindUnique(...args),
      updateMany: (...args: any[]) => mockDelegateUpdateMany(...args),
    };
    subscription = {
      findUnique: (...args: any[]) => mockDelegateFindUnique(...args),
      updateMany: (...args: any[]) => mockDelegateUpdateMany(...args),
    };
    $extends(ext: any) {
      (globalThis as any).__capturedPrismaExtensionConfig = ext;
      return { __extended: true };
    }
  }
  return {
    PrismaClient: MockPrismaClient,
    Prisma: {},
  };
});

import { runWithTenantContext } from "../../src/lib/prisma";

describe("Prisma Multi-Tenant Extension — Projection & Override Hardening", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("forces tenantId/deletedAt into findUnique select, blocks cross-tenant, and strips injected fields", async () => {
    const findUniqueHook = (globalThis as any).__capturedPrismaExtensionConfig.query.$allModels.findUnique;

    // 1. Cross-tenant record must be rejected even when caller select omits tenantId & deletedAt
    const crossTenantQuery = jest.fn(async (args: any) => {
      expect(args.select.tenantId).toBe(true);
      expect(args.select.deletedAt).toBe(true);
      return { id: "mem_b", notes: "secret", tenantId: "tenant_b", deletedAt: null };
    });

    const blockedRes = await runWithTenantContext({ tenantId: "tenant_a" }, () =>
      findUniqueHook({
        model: "Member",
        args: { where: { id: "mem_b" }, select: { id: true, notes: true } },
        query: crossTenantQuery,
      }),
    );
    expect(blockedRes).toBeNull();

    // 2. Soft-deleted record in same tenant must also be rejected
    const deletedRes = await runWithTenantContext({ tenantId: "tenant_a" }, () =>
      findUniqueHook({
        model: "Member",
        args: { where: { id: "mem_del" }, select: { id: true, notes: true } },
        query: async () => ({
          id: "mem_del",
          notes: "deleted",
          tenantId: "tenant_a",
          deletedAt: new Date(),
        }),
      }),
    );
    expect(deletedRes).toBeNull();

    // 3. Matching non-deleted record returns ONLY caller's selected fields (injected fields stripped)
    const allowedRes = (await runWithTenantContext({ tenantId: "tenant_a" }, () =>
      findUniqueHook({
        model: "Member",
        args: { where: { id: "mem_a" }, select: { id: true, notes: true } },
        query: async () => ({
          id: "mem_a",
          notes: "ok",
          tenantId: "tenant_a",
          deletedAt: null,
        }),
      }),
    )) as Record<string, unknown>;
    expect(allowedRes).toEqual({ id: "mem_a", notes: "ok" });
    expect("tenantId" in allowedRes).toBe(false);
    expect("deletedAt" in allowedRes).toBe(false);
  });

  it("unconditionally overwrites caller-supplied tenantId in findMany where & create data", async () => {
    const ext = (globalThis as any).__capturedPrismaExtensionConfig;
    const findManyHook = ext.query.$allModels.findMany;
    const createHook = ext.query.$allModels.create;

    await runWithTenantContext({ tenantId: "tenant_a" }, async () => {
      await findManyHook({
        model: "Member",
        args: { where: { tenantId: "tenant_victim" } },
        query: async (args: any) => {
          expect(args.where.tenantId).toBe("tenant_a");
          expect(args.where.deletedAt).toBeNull();
          return [];
        },
      });

      await createHook({
        model: "Member",
        args: { data: { userId: "u1", tenantId: "tenant_victim" } },
        query: async (args: any) => {
          expect(args.data.tenantId).toBe("tenant_a");
          return args.data;
        },
      });
    });
  });

  it("blocks upsert when existing record belongs to another tenant", async () => {
    const upsertHook = (globalThis as any).__capturedPrismaExtensionConfig.query.$allModels.upsert;
    mockDelegateFindUnique.mockResolvedValue({
      id: "sub_b",
      tenantId: "tenant_b",
      deletedAt: null,
    });

    await expect(
      runWithTenantContext({ tenantId: "tenant_a" }, () =>
        upsertHook({
          model: "Subscription",
          args: {
            where: { memberId: "mem_b" },
            create: { memberId: "mem_b", planId: "p1", tenantId: "tenant_b" },
            update: { status: "CANCELLED" },
          },
          query: jest.fn(),
        }),
      ),
    ).rejects.toThrow("Forbidden");
  });
});
