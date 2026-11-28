// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Unit Tests: Real Pusher Channel Authorization Route
// ═══════════════════════════════════════════════════════════════

const mockVerifyActiveSession = jest.fn();
const mockRateLimit = jest.fn();
const mockAuthorizeChannel = jest.fn();

jest.mock("@/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/lib/action-utils", () => ({
  verifyActiveSession: (...args: any[]) => mockVerifyActiveSession(...args),
}));

jest.mock("@/lib/rate-limit", () => ({
  rateLimit: (...args: any[]) => mockRateLimit(...args),
}));

jest.mock("@/lib/pusher-server", () => ({
  pusherServer: {
    authorizeChannel: (...args: any[]) => mockAuthorizeChannel(...args),
  },
}));

import { POST } from "../../src/app/api/pusher/auth/route";

function makeAuthRequest(body: Record<string, unknown>, ip = "127.0.0.1") {
  return new Request("http://localhost:3000/api/pusher/auth", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/pusher/auth — Real Route Handler Security Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRateLimit.mockResolvedValue({ success: true, remaining: 59, limit: 60 });
    mockAuthorizeChannel.mockImplementation((socketId: string, channel: string) => ({
      auth: `mock_sig:${socketId}:${channel}`,
    }));
  });

  it("returns 401 when verifyActiveSession throws (unauthenticated or suspended)", async () => {
    mockVerifyActiveSession.mockRejectedValue(new Error("Unauthorized"));

    const res = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-user-u1" }),
    );
    expect(res.status).toBe(401);
  });

  it("returns 429 when rate limit is exceeded", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "u1",
      role: "MEMBER",
      tenantId: "t1",
    });
    mockRateLimit.mockResolvedValue({ success: false, remaining: 0, limit: 60 });

    const res = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-user-u1" }),
    );
    expect(res.status).toBe(429);
  });

  it("returns 400 for missing or malformed socket_id / channel_name", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "u1",
      role: "MEMBER",
      tenantId: "t1",
    });

    const missingRes = await POST(makeAuthRequest({ socket_id: "123.456" }));
    expect(missingRes.status).toBe(400);

    const badSocketRes = await POST(
      makeAuthRequest({ socket_id: "not-valid", channel_name: "private-user-u1" }),
    );
    expect(badSocketRes.status).toBe(400);

    const badChannelRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-user-u1;drop" }),
    );
    expect(badChannelRes.status).toBe(400);
  });

  it("allows user to subscribe to their own private-user channel and blocks others", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "user_100",
      role: "MEMBER",
      tenantId: "tenant_alpha",
    });

    const ownRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-user-user_100" }),
    );
    expect(ownRes.status).toBe(200);
    expect(mockAuthorizeChannel).toHaveBeenCalledWith("123.456", "private-user-user_100");

    const otherRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-user-user_200" }),
    );
    expect(otherRes.status).toBe(403);
  });

  it("fails closed (403) on private-tenant-* when user has null/undefined tenantId", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "user_no_tenant",
      role: "MEMBER",
      tenantId: null,
    });

    const res = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_alpha" }),
    );
    expect(res.status).toBe(403);
    expect(mockAuthorizeChannel).not.toHaveBeenCalled();
  });

  it("blocks cross-tenant subscription and allows same-tenant subscription", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "user_100",
      role: "MEMBER",
      tenantId: "tenant_alpha",
    });

    const sameRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_alpha" }),
    );
    expect(sameRes.status).toBe(200);

    const crossRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_beta" }),
    );
    expect(crossRes.status).toBe(403);
  });

  it("restricts private-tenant-{id}-staff channels to staff roles in the same tenant", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "member_1",
      role: "MEMBER",
      tenantId: "tenant_alpha",
    });
    const memberRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_alpha-staff" }),
    );
    expect(memberRes.status).toBe(403);

    mockVerifyActiveSession.mockResolvedValue({
      id: "staff_1",
      role: "RECEPTIONIST",
      tenantId: "tenant_alpha",
    });
    const staffRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_alpha-staff" }),
    );
    expect(staffRes.status).toBe(200);
  });

  it("rejects unrecognized channels for non-SUPER_ADMIN and allows SUPER_ADMIN diagnostics", async () => {
    mockVerifyActiveSession.mockResolvedValue({
      id: "admin_1",
      role: "ADMIN",
      tenantId: "tenant_alpha",
    });
    const unknownRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "presence-global-metrics" }),
    );
    expect(unknownRes.status).toBe(403);

    mockVerifyActiveSession.mockResolvedValue({
      id: "super_1",
      role: "SUPER_ADMIN",
      tenantId: null,
    });
    const superRes = await POST(
      makeAuthRequest({ socket_id: "123.456", channel_name: "private-tenant-tenant_alpha" }),
    );
    expect(superRes.status).toBe(200);
  });
});
