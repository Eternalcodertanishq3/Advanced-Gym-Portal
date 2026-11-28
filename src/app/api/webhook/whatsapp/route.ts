import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Meta WhatsApp Cloud API Webhook Handler
// ═══════════════════════════════════════════════════════════════

const MAX_WEBHOOK_BYTES = 1024 * 1024;

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verification handler for Meta Webhook subscription validation.
 */
export async function GET(req: Request) {
  const forwarded = req.headers.get("x-forwarded-for");
  const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
  const limiter = await rateLimit(`api:webhook:whatsapp:get:${ip}`, 30, 60);
  if (!limiter.success) {
    return new Response("Rate limit exceeded", { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
  if (!verifyToken) {
    console.error("CRITICAL: WHATSAPP_VERIFY_TOKEN is not configured.");
    return new Response("Configuration error", { status: 500 });
  }

  if (mode === "subscribe" && token && safeCompare(token, verifyToken)) {
    return new Response(challenge || "", { status: 200 });
  }

  console.warn("WhatsApp Webhook verification failed. Invalid token.");
  return new Response("Forbidden", { status: 403 });
}

/**
 * Receives incoming WhatsApp event webhooks (message status updates, inbound chats).
 */
export async function POST(req: Request) {
  try {
    const forwarded = req.headers.get("x-forwarded-for");
    const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
    const limiter = await rateLimit(`api:webhook:whatsapp:${ip}`, 120, 60);
    if (!limiter.success) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    const contentLength = Number(req.headers.get("content-length") || "0");
    if (contentLength > MAX_WEBHOOK_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const rawBody = await req.text();
    if (rawBody.length > MAX_WEBHOOK_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const signature = req.headers.get("x-hub-signature-256");
    const appSecret = process.env.WHATSAPP_APP_SECRET;

    if (!appSecret) {
      console.error("CRITICAL: WHATSAPP_APP_SECRET is not configured.");
      return NextResponse.json({ error: "Configuration error" }, { status: 500 });
    }

    if (!signature) {
      return NextResponse.json({ error: "Missing webhook signature header" }, { status: 400 });
    }

    const elements = signature.split("=");
    if (elements.length !== 2 || elements[0] !== "sha256" || !/^[a-f0-9]{64}$/i.test(elements[1])) {
      return NextResponse.json({ error: "Invalid webhook signature format" }, { status: 400 });
    }

    const signatureHash = elements[1].toLowerCase();
    const expectedHash = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");

    if (!safeCompare(expectedHash, signatureHash)) {
      console.warn("Invalid Meta X-Hub-Signature-256 received.");
      return NextResponse.json({ error: "Signature verification failed" }, { status: 401 });
    }

    const payload = JSON.parse(rawBody);

    // Handle incoming messages without logging sensitive PII
    if (payload.object === "whatsapp_business_account") {
      const entry = payload.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;

      if (value?.messages?.length) {
        console.info(`Inbound WhatsApp webhook processed (${value.messages.length} message(s)).`);
      }
    }

    return NextResponse.json({ received: true });
  } catch (error: unknown) {
    console.error("WhatsApp webhook handler failed:", error);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500 });
  }
}
