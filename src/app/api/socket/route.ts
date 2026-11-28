import { NextResponse } from "next/server";
import { verifyActiveSession } from "@/lib/action-utils";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Socket Endpoint (Retired)
// ═══════════════════════════════════════════════════════════════

export async function GET() {
  try {
    await verifyActiveSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json(
    {
      status: "retired",
      message: "Socket.io endpoint retired; realtime events use Pusher (/api/pusher/auth).",
    },
    { status: 410 },
  );
}
