import { NextResponse } from "next/server";
import { verifyActiveSession } from "@/lib/action-utils";
import { pusherServer } from "@/lib/pusher-server";
import { rateLimit } from "@/lib/rate-limit";

function getPusherClientIp(headersLike: Headers): string {
  const realIp = headersLike.get("x-real-ip");
  if (realIp) {
    const clean = realIp
      .trim()
      .replace(/[^a-zA-Z0-9.:_-]/g, "")
      .slice(0, 64);
    if (clean) return clean;
  }
  const forwarded = headersLike.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const rightmost = hops[hops.length - 1];
    if (rightmost) {
      const clean = rightmost.replace(/[^a-zA-Z0-9.:_-]/g, "").slice(0, 64);
      if (clean) return clean;
    }
  }
  return "anonymous";
}

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Pusher Private & Presence Channel Authorization
 * ═══════════════════════════════════════════════════════════════
 * Strictly validates that users can only subscribe to their own
 * private-user-{userId} channel and their active tenant's
 * private-tenant-{tenantId} channel.
 */

const STAFF_ROLES = new Set([
  "SUPER_ADMIN",
  "ADMIN",
  "MANAGER",
  "RECEPTIONIST",
  "TRAINER",
  "WORKER",
]);

export async function POST(req: Request) {
  try {
    let liveUser: Awaited<ReturnType<typeof verifyActiveSession>>;
    try {
      liveUser = await verifyActiveSession();
    } catch {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ip = getPusherClientIp(req.headers);
    const limiter = await rateLimit(`api:pusher:auth:${liveUser.id}:${ip}`, 60, 60, {
      failClosed: true,
    });
    if (!limiter.success) {
      return NextResponse.json({ error: "Too many authorization requests" }, { status: 429 });
    }

    let socketId: string | null = null;
    let channelName: string | null = null;

    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("application/json")) {
      const body = await req.json().catch(() => ({}));
      socketId = typeof body.socket_id === "string" ? body.socket_id : null;
      channelName = typeof body.channel_name === "string" ? body.channel_name : null;
    } else {
      // Standard Pusher JS client sends x-www-form-urlencoded
      const formData = await req.formData();
      const rawSocketId = formData.get("socket_id");
      const rawChannelName = formData.get("channel_name");
      socketId = typeof rawSocketId === "string" ? rawSocketId : null;
      channelName = typeof rawChannelName === "string" ? rawChannelName : null;
    }

    if (!socketId || !channelName) {
      return NextResponse.json(
        { error: "Missing socket_id or channel_name parameter" },
        { status: 400 },
      );
    }

    if (!/^\d+\.\d+$/.test(socketId) || !/^[a-zA-Z0-9_=-]{1,164}$/.test(channelName)) {
      return NextResponse.json({ error: "Invalid socket_id or channel_name" }, { status: 400 });
    }

    const currentUserId = liveUser.id;
    const currentUserRole = liveUser.role;
    const currentTenantId = liveUser.tenantId;

    // 1. Authorize Private User Channel: private-user-{userId}
    if (channelName.startsWith("private-user-")) {
      const targetUserId = channelName.slice("private-user-".length);
      if (!targetUserId || (targetUserId !== currentUserId && currentUserRole !== "SUPER_ADMIN")) {
        console.warn(
          `Security Alert: User ${currentUserId} attempted cross-user subscription to ${channelName}`,
        );
        return NextResponse.json({ error: "Forbidden channel access" }, { status: 403 });
      }
    }
    // 2. Authorize Staff-Scoped Tenant Channel: private-tenant-{tenantId}-staff
    else if (channelName.startsWith("private-tenant-") && channelName.endsWith("-staff")) {
      const targetTenantId = channelName.slice(
        "private-tenant-".length,
        channelName.length - "-staff".length,
      );
      const isAuthorizedStaff =
        currentUserRole === "SUPER_ADMIN" ||
        (Boolean(currentTenantId) &&
          targetTenantId === currentTenantId &&
          STAFF_ROLES.has(currentUserRole));
      if (!isAuthorizedStaff) {
        return NextResponse.json({ error: "Forbidden staff channel access" }, { status: 403 });
      }
    }
    // 3. Authorize Private Tenant Broadcast Channel: private-tenant-{tenantId} (Fail-Closed)
    else if (channelName.startsWith("private-tenant-")) {
      const targetTenantId = channelName.slice("private-tenant-".length);
      const isAuthorizedTenantMember =
        currentUserRole === "SUPER_ADMIN" ||
        (Boolean(currentTenantId) && targetTenantId === currentTenantId);
      if (!targetTenantId || !isAuthorizedTenantMember) {
        console.warn(
          `Security Alert: User ${currentUserId} attempted cross-tenant subscription to ${channelName}`,
        );
        return NextResponse.json({ error: "Forbidden tenant channel access" }, { status: 403 });
      }
    }
    // 4. Reject any unrecognized private/presence/public channels unless SUPER_ADMIN
    else if (currentUserRole !== "SUPER_ADMIN") {
      return NextResponse.json({ error: "Unauthorized channel access" }, { status: 403 });
    }

    const authResponse = pusherServer.authorizeChannel(socketId, channelName);
    return NextResponse.json(authResponse);
  } catch (error: unknown) {
    console.error("Pusher channel auth failure:", error);
    return NextResponse.json({ error: "Channel authorization failed" }, { status: 500 });
  }
}
