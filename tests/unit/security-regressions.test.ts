import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import bcryptjs from "bcryptjs";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Adversarial Security Regression Tests (#56)
// ═══════════════════════════════════════════════════════════════

const mockAuth = jest.fn();
const mockUserFindUnique = jest.fn();
const mockSaaSPlanFindUnique = jest.fn();
const mockTenantUpdate = jest.fn();
const mockAuditLogCreate = jest.fn();
const mockMemberFindFirst = jest.fn();
const mockDietPlanFindFirst = jest.fn();
const mockMealFindFirst = jest.fn();
const mockMealCreate = jest.fn();
const mockDietLogCreate = jest.fn();
const mockWithTenantRLS = jest.fn();

jest.mock("next/headers", () => ({
  headers: jest.fn(async () => new Headers()),
  cookies: jest.fn(async () => ({
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  })),
}));

jest.mock("next/cache", () => ({
  revalidatePath: jest.fn(),
}));

jest.mock("@/lib/prisma", () => {
  const client = {
    user: { findUnique: (...args: any[]) => mockUserFindUnique(...args) },
    saaSPlan: { findUnique: (...args: any[]) => mockSaaSPlanFindUnique(...args) },
    tenant: { update: (...args: any[]) => mockTenantUpdate(...args) },
    auditLog: { create: (...args: any[]) => mockAuditLogCreate(...args) },
    member: { findFirst: (...args: any[]) => mockMemberFindFirst(...args) },
    dietPlan: { findFirst: (...args: any[]) => mockDietPlanFindFirst(...args) },
    meal: {
      findFirst: (...args: any[]) => mockMealFindFirst(...args),
      create: (...args: any[]) => mockMealCreate(...args),
    },
    dietLog: { create: (...args: any[]) => mockDietLogCreate(...args) },
  };
  return {
    __esModule: true,
    prisma: client,
    default: client,
    resolveTenantId: jest.fn(async () => undefined),
  };
});

jest.mock("@/lib/rls", () => ({
  withTenantRLS: (...args: any[]) => mockWithTenantRLS(...args),
}));

jest.mock("@auth/prisma-adapter", () => ({
  PrismaAdapter: jest.fn(() => ({})),
}));

jest.mock("next-auth", () =>
  jest.fn((cfg: any) => {
    (globalThis as any).__capturedAuthConfig = cfg;
    return {
      handlers: { GET: jest.fn(), POST: jest.fn() },
      auth: (...args: any[]) => mockAuth(...args),
      signIn: jest.fn(),
      signOut: jest.fn(),
    };
  }),
);

jest.mock("next-auth/providers/credentials", () => jest.fn((cfg: any) => ({ id: "credentials", ...cfg })));
jest.mock("next-auth/providers/google", () => jest.fn(() => ({ id: "google" })));
jest.mock("next-auth/providers/github", () => jest.fn(() => ({ id: "github" })));
jest.mock("next-auth/providers/microsoft-entra-id", () => jest.fn(() => ({ id: "azure" })));
jest.mock("next-auth/providers/apple", () => jest.fn(() => ({ id: "apple" })));
jest.mock("next-auth/providers/resend", () => jest.fn(() => ({ id: "resend" })));
jest.mock("next-auth/providers/passkey", () => ({ id: "passkey" }));

jest.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: any) => React.createElement("div", null, children),
  Tooltip: () => null,
  Legend: () => null,
}));

import { checkRateLimit, rateLimit } from "../../src/lib/rate-limit";
import { updateTenantSaaSPlan } from "../../src/actions/admin/tenant-subscription-actions";
import { logMeal } from "../../src/actions/member/diet-actions";
import { generateInvoiceHTML } from "../../src/lib/invoice-template";
import { generateReceiptHTML } from "../../src/lib/receipt-template";
import { ChartContainer } from "../../src/components/ui/chart";
import "../../src/auth";

function setupTxAndSession(role: string, tenantId: string | null) {
  mockAuth.mockResolvedValue({
    user: { id: "user_1", role, tenantId, branchId: "branch_1" },
  });
  mockUserFindUnique.mockResolvedValue({
    id: "user_1",
    role,
    status: "ACTIVE",
    branchId: "branch_1",
    deletedAt: null,
    tenantId,
    tenant: tenantId ? { id: tenantId, isActive: true, saasStatus: "ACTIVE" } : null,
  });
  const tx = {
    tenant: { update: (...args: any[]) => mockTenantUpdate(...args) },
    member: { findFirst: (...args: any[]) => mockMemberFindFirst(...args) },
    dietPlan: { findFirst: (...args: any[]) => mockDietPlanFindFirst(...args) },
    meal: {
      findFirst: (...args: any[]) => mockMealFindFirst(...args),
      create: (...args: any[]) => mockMealCreate(...args),
    },
    dietLog: { create: (...args: any[]) => mockDietLogCreate(...args) },
  };
  mockWithTenantRLS.mockImplementation(async (_scope: string, cb: (t: any) => Promise<any>) =>
    cb(tx),
  );
}

describe("Adversarial Security Regression Suite", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      AUTH_SECRET: "test_auth_secret_32_bytes_minimum_value",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  describe("1. Rate Limiter Upstash HTTP-200 Error Fail-Closed & Per-Entry Expiry", () => {
    it("treats Upstash HTTP 200 { error } payload as failure and fails closed when failClosed=true", async () => {
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock_token";

      jest.spyOn(global, "fetch").mockResolvedValue({
        ok: true,
        json: async () => [{ error: "ERR max daily request limit exceeded" }],
      } as Response);

      const res = await rateLimit("auth:cred:user@gym.test", 5, 60, { failClosed: true });
      expect(res.success).toBe(false);
      expect(res.remaining).toBe(0);
    });

    it("does not allow short-window callers to evict active long-window lockouts", async () => {
      const longKey = `long_lockout_${Date.now()}`;
      // Exhaust 300s lockout
      checkRateLimit(longKey, { limit: 1, windowMs: 300_000 });
      expect(checkRateLimit(longKey, { limit: 1, windowMs: 300_000 }).success).toBe(false);

      // Fill cache up to MAX_CACHE_SIZE with very short 5ms entries
      for (let i = 0; i < 4999; i++) {
        checkRateLimit(`short_expiring_${i}_${Date.now()}`, { limit: 5, windowMs: 5 });
      }
      await new Promise((r) => setTimeout(r, 25));

      // Trigger pruneAndEnforceLimit with a 1ms-window caller: only expired short entries should be pruned
      checkRateLimit(`short_trigger_${Date.now()}`, { limit: 5, windowMs: 1 });

      // Long lockout must still be enforced (not evicted by caller's 1ms windowMs)
      const stillBlocked = checkRateLimit(longKey, { limit: 1, windowMs: 300_000 });
      expect(stillBlocked.success).toBe(false);
    });
  });

  describe("2. updateTenantSaaSPlan Unverified Self-Upgrade Block", () => {
    it("blocks gym ADMIN from activating a SaaSPlan without verified payment", async () => {
      setupTxAndSession("ADMIN", "tenant_a");

      const res = await updateTenantSaaSPlan("plan_enterprise");
      expect(res.success).toBe(false);
      expect(res.error).toContain("Self-service plan activation without verified payment is disabled");
      expect(mockTenantUpdate).not.toHaveBeenCalled();
    });

    it("allows SUPER_ADMIN explicit plan override and writes audit log", async () => {
      setupTxAndSession("SUPER_ADMIN", null);
      mockSaaSPlanFindUnique.mockResolvedValue({
        id: "plan_enterprise",
        name: "Enterprise",
        price: 9999,
        isActive: true,
      });

      const res = await updateTenantSaaSPlan("plan_enterprise", "tenant_a");
      expect(res.success).toBe(true);
      expect(mockTenantUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "tenant_a" },
          data: expect.objectContaining({ saasPlanId: "plan_enterprise", saasStatus: "ACTIVE" }),
        }),
      );
      expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe("3. logMeal Cross-Tenant & Horizontal IDOR Blocks", () => {
    it("blocks logging into another member's or another tenant's dietPlanId", async () => {
      setupTxAndSession("MEMBER", "tenant_a");
      mockMemberFindFirst.mockResolvedValue({ id: "member_a", dietPlans: [] });
      mockDietPlanFindFirst.mockResolvedValue(null); // Not owned by member_a or not in tenant_a

      const res = await logMeal({
        name: "Injected Meal",
        calories: 500,
        dietPlanId: "diet_plan_tenant_b",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("Forbidden: Diet plan not accessible");
      expect(mockMealCreate).not.toHaveBeenCalled();
      expect(mockDietLogCreate).not.toHaveBeenCalled();
    });

    it("blocks logging an arbitrary mealId that does not belong to the verified dietPlan", async () => {
      setupTxAndSession("MEMBER", "tenant_a");
      mockMemberFindFirst.mockResolvedValue({ id: "member_a", dietPlans: [{ id: "plan_a" }] });
      mockDietPlanFindFirst.mockResolvedValue({
        id: "plan_a",
        memberId: "member_a",
        tenantId: "tenant_a",
      });
      mockMealFindFirst.mockResolvedValue(null);

      const res = await logMeal({
        name: "Meal",
        calories: 300,
        dietPlanId: "plan_a",
        mealId: "meal_from_other_plan",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("Meal does not belong");
      expect(mockDietLogCreate).not.toHaveBeenCalled();
    });

    it("blocks creating custom meals inside a shared template diet plan", async () => {
      setupTxAndSession("MEMBER", "tenant_a");
      mockMemberFindFirst.mockResolvedValue({ id: "member_a", dietPlans: [] });
      mockDietPlanFindFirst.mockResolvedValue({
        id: "template_plan_a",
        memberId: null,
        tenantId: "tenant_a",
      });

      const res = await logMeal({
        name: "Custom Meal",
        calories: 400,
        dietPlanId: "template_plan_a",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("shared template plan");
      expect(mockMealCreate).not.toHaveBeenCalled();
    });
  });

  describe("4. CredentialsProvider Anti-Oracle & Rate Limit Enforcement", () => {
    it("does not leak 2FA_REQUIRED or ACCOUNT_DISABLED when password is wrong", async () => {
      const credProvider = (globalThis as any).__capturedAuthConfig.providers.find(
        (p: any) => p.id === "credentials",
      );
      const validHash = await bcryptjs.hash("CorrectPass@123", 4);

      mockUserFindUnique.mockResolvedValue({
        id: "u_2fa",
        email: "victim@gym.test",
        password: validHash,
        status: "ACTIVE",
        twoFactorEnabled: true,
        deletedAt: null,
      });

      const wrongPassRes = await credProvider.authorize(
        { email: "victim@gym.test", password: "WrongPassword!" },
        { headers: new Headers({ "x-real-ip": "10.0.0.1" }) },
      );
      expect(wrongPassRes).toBeNull();

      mockUserFindUnique.mockResolvedValue({
        id: "u_suspended",
        email: "suspended@gym.test",
        password: validHash,
        status: "SUSPENDED",
        twoFactorEnabled: false,
        deletedAt: null,
      });

      const suspendedWrongPass = await credProvider.authorize(
        { email: "suspended@gym.test", password: "WrongPassword!" },
        { headers: new Headers({ "x-real-ip": "10.0.0.2" }) },
      );
      expect(suspendedWrongPass).toBeNull();
    });

    it("rate-limits repeated credentials brute-force attempts", async () => {
      const credProvider = (globalThis as any).__capturedAuthConfig.providers.find(
        (p: any) => p.id === "credentials",
      );
      mockUserFindUnique.mockResolvedValue(null);

      const req = { headers: new Headers({ "x-real-ip": "10.9.9.9" }) };
      for (let i = 0; i < 10; i++) {
        const res = await credProvider.authorize(
          { email: "brute@gym.test", password: "wrong" },
          req,
        );
        expect(res).toBeNull();
      }

      await expect(
        credProvider.authorize({ email: "brute@gym.test", password: "wrong" }, req),
      ).rejects.toThrow("TOO_MANY_ATTEMPTS");
    });
  });

  describe("5. Template HTML Escaping & ChartStyle CSS Injection Protection", () => {
    it("escapes XSS payloads in generateInvoiceHTML and generateReceiptHTML", () => {
      const invoiceHtml = generateInvoiceHTML({
        id: '<script>alert(1)</script>',
        amount: '" onclick="alert(2)',
        date: "2026-01-01 & <img src=x onerror=alert(3)>",
      });
      expect(invoiceHtml).not.toContain("<script>");
      expect(invoiceHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(invoiceHtml).toContain("&quot; onclick=&quot;alert(2)");

      const receiptHtml = generateReceiptHTML({
        amount: "<svg onload=alert(1)>",
        method: "UPI'\"&<>",
        date: "2026-01-01",
      });
      expect(receiptHtml).not.toContain("<svg");
      expect(receiptHtml).toContain("&lt;svg onload=alert(1)&gt;");
      expect(receiptHtml).toContain("UPI&#39;&quot;&amp;&lt;&gt;");
    });

    it("blocks CSS/HTML injection in ChartStyle id and color tokens", () => {
      const maliciousHtml = renderToStaticMarkup(
        React.createElement(ChartContainer, {
          id: 'x"]{}</style><script>alert(1)</script>',
          config: {
            safeKey: { color: "red; background-image: url(https://evil.com)" },
          },
          children: React.createElement("div", null, "chart"),
        }),
      );
      expect(maliciousHtml).not.toContain("<style");
      expect(maliciousHtml).not.toContain("evil.com");

      const mixedColorHtml = renderToStaticMarkup(
        React.createElement(ChartContainer, {
          id: "revenue_chart_1",
          config: {
            good: { color: "#E85D26" },
            bad: { color: "red; }</style><script>alert(1)</script>" },
            "bad_key;": { color: "#ffffff" },
          },
          children: React.createElement("div", null, "chart"),
        }),
      );
      expect(mixedColorHtml).toContain("--color-good: #E85D26;");
      expect(mixedColorHtml).not.toContain("alert(1)");
      expect(mixedColorHtml).not.toContain("bad_key");
    });
  });
});
