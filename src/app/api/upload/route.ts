import { NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import crypto from "crypto";
import { requireActionContext, extractClientIp, readBoundedBuffer } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Secure File Upload Endpoint
// ═══════════════════════════════════════════════════════════════

const ALLOWED_UPLOAD_TYPES = ["avatar", "document", "progress", "general"];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 128 * 1024;

function isSafeDocxArchive(buf: Buffer): boolean {
  // Verify OOXML Word document entries inside ZIP container rather than accepting arbitrary ZIP/JAR files
  const hasContentTypes = buf.includes(Buffer.from("[Content_Types].xml", "ascii"));
  const hasWordDoc = buf.includes(Buffer.from("word/document.xml", "ascii"));
  return hasContentTypes && hasWordDoc;
}

function isSafePdfBuffer(buf: Buffer): boolean {
  // Reject PDFs containing active JavaScript or Launch actions
  const headAndBody = buf.toString("latin1");
  return !/\/(JavaScript|JS|Launch|OpenAction)\b/i.test(headAndBody);
}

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
  // PDF: %PDF- (without active script actions)
  if (buf.subarray(0, 5).toString("ascii") === "%PDF-") {
    if (!isSafePdfBuffer(buf)) return null;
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
  // DOCX (OOXML ZIP container PK\x03\x04 with required Word entries)
  if (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04 &&
    declaredMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" &&
    isSafeDocxArchive(buf)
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
    // 1. Live Auth & Tenant Check
    let ctx: Awaited<ReturnType<typeof requireActionContext>>;
    try {
      ctx = await requireActionContext();
    } catch {
      return NextResponse.json({ error: "Unauthorized access" }, { status: 401 });
    }

    // 2. Fail-closed Rate Limiting (User + IP)
    const ip = extractClientIp(req.headers);
    const limiter = await rateLimit(`api:upload:${ctx.userId}:${ip}`, 10, 60, {
      failClosed: true,
    });
    if (!limiter.success) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }

    // 3. Enforce streaming body size cap (blocks Transfer-Encoding: chunked OOM)
    const boundedBody = await readBoundedBuffer(req, MAX_MULTIPART_BYTES);
    if (!boundedBody) {
      return NextResponse.json({ error: "Payload exceeds 5MB size limit" }, { status: 413 });
    }

    const formData = await new Response(new Uint8Array(boundedBody), {
      headers: { "content-type": req.headers.get("content-type") || "" },
    }).formData();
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
            "Invalid or unsupported file signature. Only JPG, PNG, WebP, safe PDF, or Word docs are allowed.",
        },
        { status: 400 },
      );
    }

    // Never reuse user-supplied filenames; generate cryptographic UUID + verified extension
    const filename = `${type}_${crypto.randomUUID()}.${verifiedFile.ext}`;
    const tenantScope = (ctx.tenantId || "global").replace(/[^a-zA-Z0-9_-]/g, "");

    // External object storage upload (required in production)
    const storageEndpoint = process.env.STORAGE_UPLOAD_URL;
    const storageToken = process.env.STORAGE_UPLOAD_TOKEN;
    const basePublicUrl = process.env.STORAGE_PUBLIC_URL?.replace(/\/$/, "");

    if (storageEndpoint && storageToken) {
      const storageRes = await fetch(
        `${storageEndpoint.replace(/\/$/, "")}/${tenantScope}/${type}/${filename}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${storageToken}`,
            "Content-Type": verifiedFile.mime,
            "Content-Disposition": `attachment; filename="${filename}"`,
          },
          body: new Uint8Array(buffer),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!storageRes.ok) {
        return NextResponse.json({ error: "Object storage upload failed" }, { status: 502 });
      }
      if (!basePublicUrl) {
        return NextResponse.json(
          { error: "STORAGE_PUBLIC_URL is required when object storage is enabled." },
          { status: 500 },
        );
      }
      return NextResponse.json(
        {
          success: true,
          url: `${basePublicUrl}/${tenantScope}/${type}/${filename}`,
          filename,
          size: buffer.byteLength,
          mimeType: verifiedFile.mime,
        },
        { headers: { "X-Content-Type-Options": "nosniff" } },
      );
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

    return NextResponse.json(
      {
        success: true,
        url: `/uploads/${tenantScope}/${type}/${filename}`,
        filename,
        size: buffer.byteLength,
        mimeType: verifiedFile.mime,
      },
      { headers: { "X-Content-Type-Options": "nosniff" } },
    );
  } catch (error: unknown) {
    console.error("File upload endpoint failure:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
