import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { ClientErrorLogSchema } from "@/lib/validators";

const MAX_LOG_ERROR_BYTES = 16 * 1024; // 16KB

/**
 * 🦅 GymFlow SaaS — Client Error Logger API
 * Receives client-side exception logs and sends them to the structured Pino server log stream.
 */
export async function POST(req: Request) {
  try {
    // 1. Rate Limiting (First proxy hop IP)
    const forwarded = req.headers.get("x-forwarded-for");
    const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
    const limiter = await rateLimit(`api:log-error:${ip}`, 15, 60);
    if (!limiter.success) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    // 2. Enforce body size cap
    const contentLength = Number(req.headers.get("content-length") || "0");
    if (contentLength > MAX_LOG_ERROR_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const rawText = await req.text();
    if (rawText.length > MAX_LOG_ERROR_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = ClientErrorLogSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid error payload" }, { status: 400 });
    }

    const { errorName, errorMessage, stack, context } = parsed.data;

    // 3. Log via sanitized logger
    logger.error(
      {
        clientErr: {
          name: errorName || "ClientError",
          message: errorMessage || "Unknown client error",
          stack: stack || undefined,
        },
        clientContext: context,
        ip,
      },
      "Client-side captured exception",
    );

    return NextResponse.json({ logged: true });
  } catch (err: unknown) {
    console.error("Failed to log client error on server:", err);
    return NextResponse.json({ error: "Internal server logging error" }, { status: 500 });
  }
}
