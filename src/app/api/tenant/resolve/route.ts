import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import crypto from "crypto";

const MAX_CLOCK_SKEW_MS = 60_000;

function verifyInternalResolveRequest(
  req: Request,
  subdomain: string,
): { ok: boolean; status?: number } {
  const secret =
    process.env.INTERNAL_API_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;

  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, status: 500 };
    }
    return { ok: true };
  }

  const ts = req.headers.get("x-internal-resolve-ts");
  const sig = req.headers.get("x-internal-resolve-sig");
  if (!ts || !sig) {
    return { ok: false, status: 401 };
  }

  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, status: 401 };
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`tenant-resolve:${subdomain}:${ts}`)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, status: 401 };
  }

  return { ok: true };
}

export async function GET(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded ? forwarded.split(",")[0].trim() : "anonymous";
  const limiter = await rateLimit(`api:tenant:resolve:${ip}`, 120, 60);
  if (!limiter.success) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { searchParams } = new URL(request.url);
  const subdomain = searchParams.get("subdomain")?.trim().toLowerCase();

  if (!subdomain || !/^[a-z0-9-]+$/.test(subdomain)) {
    return NextResponse.json({ error: "Invalid or missing subdomain" }, { status: 400 });
  }

  const authCheck = verifyInternalResolveRequest(request, subdomain);
  if (!authCheck.ok) {
    return NextResponse.json(
      { error: authCheck.status === 500 ? "Configuration error" : "Unauthorized" },
      { status: authCheck.status || 401 },
    );
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { subdomain },
      select: {
        id: true,
        subdomain: true,
        saasStatus: true,
        name: true,
        logo: true,
        currency: true,
        locale: true,
      },
    });

    return NextResponse.json(tenant);
  } catch (error) {
    console.error("Failed to resolve tenant:", error);
    return NextResponse.json({ error: "Database error" }, { status: 500 });
  }
}
