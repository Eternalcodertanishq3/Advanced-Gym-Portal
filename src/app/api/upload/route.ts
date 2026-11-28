import { NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import crypto from "crypto";
import { verifyActiveSession } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Secure File Upload Endpoint
// ═══════════════════════════════════════════════════════════════

const ALLOWED_UPLOAD_TYPES = ["avatar", "document", "progress", "general"];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function detectVerifiedMimeAndExt(
  buf: Buffer,
  declaredMime: string,
): { mime: string; ext: string } | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { mime: "application/pdf", ext: "pdf" };
  }
  // Legacy MS Word (.doc): D0 CF 11 E0 A1 B1 1A E1
  if (
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1 &&
    declaredMime === "application/msword"
  ) {
    return { mime: "application/msword", ext: "doc" };
  }
  // DOCX (ZIP container PK\x03\x04) — only allow if declared as DOCX
  if (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04 &&
    declaredMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return {
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ext: "docx",
    };
  }

  return null;
}

export async function POST(req: Request) {
  try {
    // 1. Live Auth Check
    let liveUser: Awaited<ReturnType<typeof verifyActiveSession>>;
    try {
      liveUser = await verifyActiveSession();
    } catch {
      return NextResponse.json({ error: "Unauthorized access" }, { status: 401 });
    }

    // 2. Rate Limiting (User + IP)
    const forwarded = req.headers.get("x-forwarded-for");
    const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
    const limiter = await rateLimit(`api:upload:${liveUser.id}:${ip}`, 10, 60);
    if (!limiter.success) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }

    // 3. Reject oversized bodies before buffering multipart payload
    const contentLength = Number(req.headers.get("content-length") || "0");
    if (contentLength > MAX_UPLOAD_BYTES + 1024 * 64) {
      return NextResponse.json({ error: "Payload exceeds 5MB size limit" }, { status: 413 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const rawType = (formData.get("type") as string) || "general";

    const type = rawType.replace(/[^a-zA-Z0-9]/g, "");
    if (!ALLOWED_UPLOAD_TYPES.includes(type)) {
      return NextResponse.json({ error: "Invalid upload type" }, { status: 400 });
    }

    if (!file || typeof file.arrayBuffer !== "function") {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "File exceeds 5MB size limit" }, { status: 400 });
    }

    const bytes = await file.arrayBuffer();
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "File exceeds 5MB size limit" }, { status: 400 });
    }

    const buffer = Buffer.from(bytes);
    const verifiedFile = detectVerifiedMimeAndExt(buffer, file.type);

    if (!verifiedFile) {
      return NextResponse.json(
        {
          error:
            "Invalid or unsupported file signature. Only JPG, PNG, WebP, PDF, or Word docs are allowed.",
        },
        { status: 400 },
      );
    }

    // Never reuse user-supplied filenames; generate cryptographic UUID + verified extension
    const filename = `${type}_${crypto.randomUUID()}.${verifiedFile.ext}`;
    const tenantScope = (liveUser.tenantId || "global").replace(/[^a-zA-Z0-9_-]/g, "");

    // Optional external object storage webhook/endpoint (e.g. R2/S3 presigned proxy)
    const storageEndpoint = process.env.STORAGE_UPLOAD_URL;
    const storageToken = process.env.STORAGE_UPLOAD_TOKEN;

    if (storageEndpoint && storageToken) {
      const storageRes = await fetch(
        `${storageEndpoint.replace(/\/$/, "")}/${tenantScope}/${type}/${filename}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${storageToken}`,
            "Content-Type": verifiedFile.mime,
          },
          body: buffer,
        },
      );
      if (!storageRes.ok) {
        return NextResponse.json({ error: "Object storage upload failed" }, { status: 502 });
      }
      const basePublicUrl = process.env.STORAGE_PUBLIC_URL?.replace(/\/$/, "");
      return NextResponse.json({
        success: true,
        url: basePublicUrl
          ? `${basePublicUrl}/${tenantScope}/${type}/${filename}`
          : `/uploads/${tenantScope}/${type}/${filename}`,
        filename,
        size: buffer.byteLength,
        mimeType: verifiedFile.mime,
      });
    }

    if (process.env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "Persistent object storage is not configured for production uploads." },
        { status: 503 },
      );
    }

    // Local development fallback scoped by tenant
    const uploadDir = join(process.cwd(), "public", "uploads", tenantScope, type);
    await mkdir(uploadDir, { recursive: true });
    await writeFile(join(uploadDir, filename), buffer);

    return NextResponse.json({
      success: true,
      url: `/uploads/${tenantScope}/${type}/${filename}`,
      filename,
      size: buffer.byteLength,
      mimeType: verifiedFile.mime,
    });
  } catch (error: unknown) {
    console.error("File upload endpoint failure:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
