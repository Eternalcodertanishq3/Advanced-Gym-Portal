import crypto from "crypto";
import { resolveTenantId, runWithTenantContext, tenantStorage } from "../../src/lib/prisma";
import { headers } from "next/headers";

// Mock next/headers module
jest.mock("next/headers", () => ({
  headers: jest.fn(),
}));

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Integration Tests: Multi-Tenant Context Resolution
// ═══════════════════════════════════════════════════════════════

describe("Multi-Tenant Context Integration Tests", () => {
  const originalSecret = process.env.INTERNAL_TENANT_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.INTERNAL_TENANT_SECRET;
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.INTERNAL_TENANT_SECRET;
    } else {
      process.env.INTERNAL_TENANT_SECRET = originalSecret;
    }
  });

  it("should resolve tenantId from AsyncLocalStorage store via tenantStorage or runWithTenantContext", async () => {
    await tenantStorage.run({ tenantId: "tenant_abc_123" }, async () => {
      const tenantId = await resolveTenantId();
      expect(tenantId).toBe("tenant_abc_123");
    });

    await runWithTenantContext({ tenantId: "tenant_ctx_456" }, async () => {
      expect(await resolveTenantId()).toBe("tenant_ctx_456");
    });

    await runWithTenantContext({ bypass: true }, async () => {
      expect(await resolveTenantId()).toBeUndefined();
    });
  });

  it("should reject unsigned x-tenant-id HTTP header to prevent tenant spoofing", async () => {
    process.env.INTERNAL_TENANT_SECRET = "test_internal_tenant_secret";

    const mockHeaders = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === "x-tenant-id") return "tenant_header_789";
        return null;
      }),
    };
    (headers as jest.Mock).mockResolvedValue(mockHeaders);

    const tenantId = await resolveTenantId();
    expect(tenantId).toBeUndefined();
  });

  it("should reject x-tenant-id with invalid x-tenant-sig HMAC signature", async () => {
    process.env.INTERNAL_TENANT_SECRET = "test_internal_tenant_secret";

    const mockHeaders = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === "x-tenant-id") return "tenant_header_789";
        if (key === "x-tenant-sig") return "deadbeef";
        return null;
      }),
    };
    (headers as jest.Mock).mockResolvedValue(mockHeaders);

    const tenantId = await resolveTenantId();
    expect(tenantId).toBeUndefined();
  });

  it("should accept x-tenant-id only when paired with valid HMAC x-tenant-sig", async () => {
    const secret = "test_internal_tenant_secret";
    process.env.INTERNAL_TENANT_SECRET = secret;
    const expectedSig = crypto.createHmac("sha256", secret).update("tenant_header_789").digest("hex");

    const mockHeaders = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === "x-tenant-id") return "tenant_header_789";
        if (key === "x-tenant-sig") return expectedSig;
        return null;
      }),
    };
    (headers as jest.Mock).mockResolvedValue(mockHeaders);

    const tenantId = await resolveTenantId();
    expect(tenantId).toBe("tenant_header_789");
  });

  it("should return undefined if neither store nor headers exist (safe for CLI context)", async () => {
    (headers as jest.Mock).mockRejectedValue(
      new Error("Headers are not available outside request context"),
    );

    const tenantId = await resolveTenantId();
    expect(tenantId).toBeUndefined();
  });
});
