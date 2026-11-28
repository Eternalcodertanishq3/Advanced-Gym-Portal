import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Production Health & Telemetry API
// ═══════════════════════════════════════════════════════════════

function isAuthorizedMonitor(req: Request): boolean {
  const secret = process.env.HEALTH_CHECK_SECRET || process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");
  if (!secret || !authHeader) return false;
  const expected = `Bearer ${secret}`;
  const bufA = Buffer.from(authHeader, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(req: Request) {
  const startTime = Date.now();
  const forwarded = req.headers.get("x-forwarded-for");
  const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
  const limiter = await rateLimit(`api:health:${ip}`, 60, 60);
  if (!limiter.success) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const includeTelemetry = isAuthorizedMonitor(req);

  try {
    await prisma.$queryRawUnsafe("SELECT 1;");
    const dbLatencyMs = Date.now() - startTime;

    const payload: Record<string, unknown> = {
      status: "HEALTHY",
      timestamp: new Date().toISOString(),
      database: {
        status: "CONNECTED",
        latencyMs: dbLatencyMs,
      },
    };

    if (includeTelemetry) {
      const memoryUsage = process.memoryUsage();
      payload.uptimeSeconds = Math.floor(process.uptime());
      payload.memory = {
        heapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024),
        heapTotalMb: Math.round(memoryUsage.heapTotal / 1024 / 1024),
        rssMb: Math.round(memoryUsage.rss / 1024 / 1024),
      };
      payload.environment = process.env.NODE_ENV || "development";
      payload.version = "2.0.0-production";
    }

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        "Cache-Control": "no-store, max-age=0",
        "X-Response-Time-Ms": dbLatencyMs.toString(),
      },
    });
  } catch (error: unknown) {
    console.error("Health check probe failed:", error);
    const errorLatencyMs = Date.now() - startTime;
    return NextResponse.json(
      {
        status: "UNHEALTHY",
        timestamp: new Date().toISOString(),
        database: {
          status: "DISCONNECTED",
          latencyMs: errorLatencyMs,
        },
      },
      { status: 503 },
    );
  }
}
