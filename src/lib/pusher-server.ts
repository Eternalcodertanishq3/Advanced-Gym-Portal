import PusherServer from "pusher";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Pusher Server SDK Initialization & Safe Trigger
 * ═══════════════════════════════════════════════════════════════
 */

const appId = process.env.PUSHER_APP_ID || "";
const key = process.env.NEXT_PUBLIC_PUSHER_KEY || "";
const secret = process.env.PUSHER_SECRET || "";
const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER || "ap2";

export function isPusherConfigured(): boolean {
  return Boolean(appId && key && secret);
}

export const pusherServer = new PusherServer({
  appId,
  key,
  secret,
  cluster,
  useTLS: true,
});

/**
 * Safely emits a realtime Pusher event without breaking the calling mutation
 * if Pusher credentials are unconfigured or the upstream network request fails.
 */
export async function triggerRealtimeEvent(
  channel: string | string[],
  event: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  if (!isPusherConfigured()) {
    return false;
  }

  try {
    await pusherServer.trigger(channel, event, data);
    return true;
  } catch (err) {
    console.warn(`[Pusher] Failed to trigger "${event}" on channel:`, err);
    return false;
  }
}
