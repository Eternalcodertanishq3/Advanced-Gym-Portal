import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Real Unit Tests: Rate Limit, 2FA, Billing & Cron
// ═══════════════════════════════════════════════════════════════

const mockCookieSet = jest.fn();
const mockCookieGet = jest.fn();
const mockCookieDelete = jest.fn();

const mockUserFindUnique = jest.fn();
const mockUserUpdate = jest.fn();
const mockUserUpdateMany = jest.fn();
const mockMemberFindFirst = jest.fn();
const mockPlanFindUnique = jest.fn();
const mockPaymentFindFirst = jest.fn();
const mockSubscriptionFindUnique = jest.fn();
const mockSubscriptionUpsert = jest.fn();
const mockPaymentCreate = jest.fn();
const mockMemberUpdate = jest.fn();
const mockQueryRaw = jest.fn();

const mockAuth = jest.fn();
const mockWithTenantRLS = jest.fn();
const mockRazorpayOrdersFetch = jest.fn();
const mockRazorpayPaymentsFetch = jest.fn();
const mockProcessOverdueSuspensions = jest.fn();

jest.mock("next/headers", () => ({
  cookies: jest.fn(async () => ({
    set: (...args: any[]) => mockCookieSet(...args),
    get: (...args: any[]) => mockCookieGet(...args),
    delete: (...args: any[]) => mockCookieDelete(...args),
  })),
  headers: jest.fn(async () => new Headers()),
}));

jest.mock("next/cache", () => ({
  revalidatePath: jest.fn(),
}));

jest.mock("@/lib/prisma", () => {
  const client = {
    user: {
      findUnique: (...args: any[]) => mockUserFindUnique(...args),
      update: (...args: any[]) => mockUserUpdate(...args),
      updateMany: (...args: any[]) => mockUserUpdateMany(...args),
    },
    member: {
      findFirst: (...args: any[]) => mockMemberFindFirst(...args),
      update: (...args: any[]) => mockMemberUpdate(...args),
    },
    plan: {
      findUnique: (...args: any[]) => mockPlanFindUnique(...args),
    },
    payment: {
      findFirst: (...args: any[]) => mockPaymentFindFirst(...args),
      create: (...args: any[]) => mockPaymentCreate(...args),
    },
    subscription: {
      findUnique: (...args: any[]) => mockSubscriptionFindUnique(...args),
      upsert: (...args: any[]) => mockSubscriptionUpsert(...args),
    },
    $queryRaw: (...args: any[]) => mockQueryRaw(...args),
  };
  return {
    __esModule: true,
    prisma: client,
    default: client,
    resolveTenantId: jest.fn(async () => undefined),
  };
});

jest.mock("@/auth", () => ({
  auth: (...args: any[]) => mockAuth(...args),
}));

jest.mock("@/lib/rls", () => ({
  withTenantRLS: (...args: any[]) => mockWithTenantRLS(...args),
}));

jest.mock("@/lib/razorpay", () => ({
  razorpay: {
    orders: {
      create: jest.fn(),
      fetch: (...args: any[]) => mockRazorpayOrdersFetch(...args),
    },
    payments: {
      fetch: (...args: any[]) => mockRazorpayPaymentsFetch(...args),
    },
  },
}));

jest.mock("@/lib/notification-service", () => ({
  NotificationService: {
    sendEmail: jest.fn(async () => ({ success: true })),
  },
}));

jest.mock("@/lib/pusher-server", () => ({
  triggerRealtimeEvent: jest.fn(async () => {}),
}));

jest.mock("@/lib/dunning-service", () => ({
  DunningService: {
    processOverdueSuspensions: (...args: any[]) => mockProcessOverdueSuspensions(...args),
  },
}));

import { rateLimit } from "../../src/lib/rate-limit";
import { verify2FAOtp } from "../../src/actions/auth/two-factor-actions";
import { verifyHmacToken } from "../../src/lib/action-utils";
import { verifyPaymentSignature } from "../../src/actions/member/billing-actions";
import { GET as cronGET } from "../../src/app/api/cron/route";

function setupMemberSessionAndRLS(memberSub: any = null) {
  mockAuth.mockResolvedValue({
    user: { id: "u_mem", role: "MEMBER", tenantId: "t1", branchId: "b1" },
  });
  mockUserFindUnique.mockResolvedValue({
    id: "u_mem",
    role: "MEMBER",
    status: "ACTIVE",
    branchId: "b1",
    deletedAt: null,
    tenantId: "t1",
    tenant: { id: "t1", isActive: true, saasStatus: "ACTIVE" },
  });
  const tx = {
    member: {
      findFirst: (...args: any[]) => mockMemberFindFirst(...args),
      update: (...args: any[]) => mockMemberUpdate(...args),
    },
    plan: {
      findUnique: (...args: any[]) => mockPlanFindUnique(...args),
    },
    payment: {
      findFirst: (...args: any[]) => mockPaymentFindFirst(...args),
      create: (...args: any[]) => mockPaymentCreate(...args),
    },
    subscription: {
      findUnique: (...args: any[]) => mockSubscriptionFindUnique(...args),
      upsert: (...args: any[]) => mockSubscriptionUpsert(...args),
    },
    $queryRaw: (...args: any[]) => mockQueryRaw(...args),
  };
  mockWithTenantRLS.mockImplementation(async (_scope: string, cb: (t: any) => Promise<any>) =>
    cb(tx),
  );
  mockMemberFindFirst.mockResolvedValue({
    id: "m1",
    user: { tenantId: "t1", branchId: "b1" },
    subscription: memberSub,
  });
}

describe("Production Hardening — Real Module Unit Tests", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      AUTH_SECRET: "test_auth_secret_32_bytes_minimum_value",
      CRON_SECRET: "test_cron_secret_value",
      RAZORPAY_KEY_ID: "rzp_test_key",
      RAZORPAY_KEY_SECRET: "rzp_test_secret",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  describe("1. Rate Limiter Fail-Closed & Redis Lua Behavior", () => {
    it("fails closed when Redis fails and failClosed=true", async () => {
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock_token";

      const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockRejectedValue(new Error("Redis connection refused"));

      const res = await rateLimit(`sensitive:${Date.now()}`, 5, 60, { failClosed: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(res.success).toBe(false);
      expect(res.remaining).toBe(0);
    });

    it("falls back to local bounded limiter when Redis fails and failClosed is false", async () => {
      process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock_token";

      jest.spyOn(global, "fetch").mockRejectedValue(new Error("Redis timeout"));

      const res = await rateLimit(`noncritical:${Date.now()}`, 5, 60);
      expect(res.success).toBe(true);
      expect(res.remaining).toBe(4);
    });
  });

  describe("2. 2FA OTP Verification & Atomic CAS Attempt Lockout", () => {
    it("rejects non-6-digit OTPs before querying DB", async () => {
      const res = await verify2FAOtp("user@gym.test", "12ab");
      expect(res.success).toBe(false);
      expect(res.error).toContain("6 digits");
      expect(mockUserFindUnique).not.toHaveBeenCalled();
    });

    it("atomically invalidates OTP after 5th failed verification attempt via CAS updateMany", async () => {
      const realHash = crypto.createHash("sha256").update("654321").digest("hex");
      mockUserFindUnique.mockResolvedValue({
        id: "u_2fa",
        email: "user_lock@gym.test",
        twoFactorCode: `${realHash}:4`,
        twoFactorExpires: new Date(Date.now() + 60_000),
        deletedAt: null,
      });
      mockUserUpdateMany.mockResolvedValue({ count: 1 });

      const res = await verify2FAOtp("user_lock@gym.test", "000000");
      expect(res.success).toBe(false);
      expect(mockUserUpdateMany).toHaveBeenCalledWith({
        where: { id: "u_2fa", twoFactorCode: `${realHash}:4` },
        data: { twoFactorCode: null, twoFactorExpires: null },
      });
    });

    it("issues a single-use server-signed proof token & DB nonce via atomic CAS on valid OTP", async () => {
      const otp = "654321";
      const realHash = crypto.createHash("sha256").update(otp).digest("hex");
      mockUserFindUnique.mockResolvedValue({
        id: "u_2fa",
        email: "user_ok@gym.test",
        twoFactorCode: `${realHash}:0`,
        twoFactorExpires: new Date(Date.now() + 60_000),
        deletedAt: null,
      });
      mockUserUpdateMany.mockResolvedValue({ count: 1 });

      const res = await verify2FAOtp("user_ok@gym.test", otp);
      expect(res.success).toBe(true);
      expect(res.verificationToken).toBeDefined();

      const verified = verifyHmacToken<{ userId: string; email: string; nonce: string }>(
        res.verificationToken,
        "2fa-proof",
      );
      expect(verified).not.toBeNull();
      expect(verified?.userId).toBe("u_2fa");
      expect(mockCookieSet).toHaveBeenCalledWith(
        "gf_2fa_proof",
        res.verificationToken,
        expect.objectContaining({ httpOnly: true }),
      );
      expect(mockCookieDelete).toHaveBeenCalledWith("gf_2fa_challenge");
    });
  });

  describe("3. Billing Signature Verification, Capture Check, No Mock Fallback & Rule 4", () => {
    it("fails closed when Razorpay keys are unset (no mock_key_secret fallback)", async () => {
      delete process.env.RAZORPAY_KEY_SECRET;
      setupMemberSessionAndRLS(null);

      const res = await verifyPaymentSignature({
        razorpay_order_id: "order_1",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "anything",
        planId: "plan_gold",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("not configured");
    });

    it("blocks early renewal when active subscription has > 30 days remaining (AGENTS.md Rule 4)", async () => {
      setupMemberSessionAndRLS({
        status: "ACTIVE",
        endDate: new Date(Date.now() + 45 * 24 * 60 * 60 * 1000),
      });

      const res = await verifyPaymentSignature({
        razorpay_order_id: "order_1",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "any",
        planId: "plan_gold",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("Early renewal is locked");
    });

    it("rejects plan-swap attack when Razorpay order notes.planId differs from client planId", async () => {
      setupMemberSessionAndRLS(null);

      const orderId = "order_cheap";
      const paymentId = "pay_123";
      const sig = crypto
        .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");

      mockRazorpayOrdersFetch.mockResolvedValue({
        id: orderId,
        amount: 50000,
        notes: { memberId: "m1", tenantId: "t1", planId: "plan_basic" },
      });
      mockRazorpayPaymentsFetch.mockResolvedValue({
        id: paymentId,
        order_id: orderId,
        status: "captured",
        amount: 50000,
      });

      const res = await verifyPaymentSignature({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
        planId: "plan_vip_expensive",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("Plan mismatch");
    });

    it("rejects payments that are authorized/failed and not captured", async () => {
      setupMemberSessionAndRLS(null);

      const orderId = "order_unpaid";
      const paymentId = "pay_auth_only";
      const sig = crypto
        .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");

      mockRazorpayOrdersFetch.mockResolvedValue({
        id: orderId,
        amount: 50000,
        notes: { memberId: "m1", tenantId: "t1", planId: "plan_basic" },
      });
      mockRazorpayPaymentsFetch.mockResolvedValue({
        id: paymentId,
        order_id: orderId,
        status: "authorized",
        amount: 50000,
      });

      const res = await verifyPaymentSignature({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
        planId: "plan_basic",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("not been captured");
    });
  });

  describe("4. Scheduled Cron Route (/api/cron)", () => {
    it("rejects unauthorized cron requests with 401", async () => {
      const req = new Request("http://localhost:3000/api/cron", {
        headers: { authorization: "Bearer wrong_secret" },
      });
      const res = await cronGET(req);
      expect(res.status).toBe(401);
    });

    it("runs expiration inside SUPER_ADMIN_BYPASS RLS and triggers dunning suspensions", async () => {
      const mockTx = {
        subscription: {
          findMany: jest.fn().mockResolvedValue([
            { id: "sub_1", memberId: "mem_1" },
            { id: "sub_2", memberId: "mem_2" },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        member: {
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        tenant: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };

      mockWithTenantRLS.mockImplementation(async (_tenantId: string, cb: (tx: any) => Promise<any>) => {
        return cb(mockTx);
      });
      mockProcessOverdueSuspensions.mockResolvedValue({ suspendedCount: 3 });

      const req = new Request("http://localhost:3000/api/cron", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      });
      const res = await cronGET(req);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(mockWithTenantRLS).toHaveBeenCalledWith("SUPER_ADMIN_BYPASS", expect.any(Function));
      expect(mockProcessOverdueSuspensions).toHaveBeenCalledTimes(1);
      expect(body.data.expiredSubscriptionsCount).toBe(2);
      expect(body.data.expiredMembersCount).toBe(2);
      expect(body.data.expiredTenantsCount).toBe(1);
      expect(body.data.suspendedDunningCount).toBe(3);
    });
  });
});
