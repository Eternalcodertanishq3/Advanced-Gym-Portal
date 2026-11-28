import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";

const MAX_CSP_REPORT_BYTES = 16 * 1024; // 16KB

function sanitizeCspField(value: unknown, maxLen = 300): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .slice(0, maxLen);
}

export async function POST(req: Request) {
  try {
    const forwarded = req.headers.get("x-forwarded-for");
    const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
    const limiter = await rateLimit(`api:csp-report:${ip}`, 20, 60);
    if (!limiter.success) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    const contentLength = Number(req.headers.get("content-length") || "0");
    if (contentLength > MAX_CSP_REPORT_BYTES) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }

    const contentType = req.headers.get("content-type");
    let reportPayload: any = null;

    if (
      contentType?.includes("application/csp-report") ||
      contentType?.includes("application/json")
    ) {
      const text = await req.text();
      if (text.length > MAX_CSP_REPORT_BYTES) {
        return NextResponse.json({ error: "Payload too large" }, { status: 413 });
      }
      try {
        const body = JSON.parse(text);
        reportPayload = body["csp-report"] || body;
      } catch {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
    } else {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 400 });
    }

    if (reportPayload && typeof reportPayload === "object") {
      const blockedUri = sanitizeCspField(reportPayload["blocked-uri"]);
      const violatedDirective = sanitizeCspField(reportPayload["violated-directive"]);
      const originalPolicy = sanitizeCspField(reportPayload["original-policy"], 500);
      const documentUri = sanitizeCspField(reportPayload["document-uri"]);

      console.warn("Content-Security-Policy (CSP) Violation Detected:", {
        blockedUri,
        violatedDirective,
        documentUri,
        originalPolicy,
      });
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error: unknown) {
    console.error("CSP report ingestion failure:", error);
    return NextResponse.json({ error: "Internal processing error" }, { status: 500 });
  }
}
