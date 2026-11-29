import { NextResponse } from "next/server";
import NextAuth from "next-auth";
import { authConfig } from "./auth.config";
import { ROUTES } from "@/lib/constants";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Multi-Tenant Middleware Router
// ═══════════════════════════════════════════════════════════════

const { auth } = NextAuth(authConfig);

const publicRoutes = [
  ROUTES.LOGIN,
  ROUTES.REGISTER,
  ROUTES.FORGOT_PASSWORD,
  ROUTES.RESET_PASSWORD,
  ROUTES.VERIFY_OTP,
  "/verify-email",
  "/privacy",
  "/terms",
  "/setup",
  "/maintenance",
  "/",
];

const authRoutes = [
  ROUTES.LOGIN,
  ROUTES.REGISTER,
  ROUTES.FORGOT_PASSWORD,
  ROUTES.RESET_PASSWORD,
  ROUTES.VERIFY_OTP,
];

// In-memory cache for Tenant Resolution with 5 minutes TTL & Size limit
interface CacheEntry {
  tenant: {
    id: string;
    subdomain: string;
    saasStatus: string;
    name: string;
    logo: string | null;
    currency: string;
    locale: string;
  } | null;
  expiresAt: number;
}

const globalForTenantCache = globalThis as unknown as {
  tenantCache: Map<string, CacheEntry> | undefined;
};

const tenantCache = globalForTenantCache.tenantCache ?? new Map<string, CacheEntry>();

if (process.env.NODE_ENV !== "production") {
  globalForTenantCache.tenantCache = tenantCache;
}

const MAX_CACHE_SIZE = 1000;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const NEGATIVE_CACHE_TTL_MS = 30 * 1000; // 30 seconds for confirmed missing tenants

async function hmacSha256Hex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signTenantResolveRequest(
  subdomain: string,
  timestamp: string,
): Promise<string | null> {
  const secret =
    process.env.INTERNAL_API_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return hmacSha256Hex(secret, `tenant-resolve:${subdomain}:${timestamp}`);
}

async function signTenantContextHeader(tenantId: string): Promise<string | null> {
  const secret = process.env.INTERNAL_TENANT_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return hmacSha256Hex(secret, tenantId);
}

function getAllowedRootDomains(): string[] {
  const roots = new Set<string>(["localhost", "127.0.0.1"]);
  const envRoot = process.env.ROOT_DOMAIN?.trim().toLowerCase().replace(/:\d+$/, "");
  if (envRoot) roots.add(envRoot);

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (appUrl) {
    try {
      const parsed = new URL(appUrl);
      roots.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore invalid NEXT_PUBLIC_APP_URL
    }
  }

  const vercelUrl = process.env.VERCEL_URL?.trim().toLowerCase().replace(/:\d+$/, "");
  if (vercelUrl) roots.add(vercelUrl);

  return Array.from(roots);
}

function parseValidatedHost(rawHost: string): {
  valid: boolean;
  hostname: string;
  port: string;
  rootDomain: string;
  tenantSlug: string | null;
} {
  const host = rawHost.trim().toLowerCase();
  const colonIdx = host.lastIndexOf(":");
  const hostname = colonIdx > -1 ? host.slice(0, colonIdx) : host;
  const port = colonIdx > -1 ? host.slice(colonIdx + 1) : "";

  if (!hostname || !/^[a-z0-9.-]+$/.test(hostname) || (port && !/^\d{1,5}$/.test(port))) {
    return { valid: false, hostname: "", port: "", rootDomain: "", tenantSlug: null };
  }

  const allowedRoots = getAllowedRootDomains();
  for (const root of allowedRoots) {
    if (hostname === root) {
      return { valid: true, hostname, port, rootDomain: root, tenantSlug: null };
    }
    if (hostname.endsWith(`.${root}`)) {
      const prefix = hostname.slice(0, hostname.length - root.length - 1);
      // Only allow single-label subdomain slugs
      if (prefix && /^[a-z0-9-]+$/.test(prefix)) {
        const slug =
          prefix !== "www" && prefix !== "app" && prefix !== "admin-saas" ? prefix : null;
        return { valid: true, hostname, port, rootDomain: root, tenantSlug: slug };
      }
    }
  }

  return { valid: false, hostname, port, rootDomain: "", tenantSlug: null };
}

async function verifyImpersonationCookieEdge(
  rawCookie: string | undefined,
  actorId: string | undefined,
): Promise<{ targetUserId: string; targetRole?: string } | null> {
  if (!rawCookie || !actorId) return null;
  const baseSecret =
    process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || process.env.INTERNAL_API_SECRET;
  if (!baseSecret) return null;

  const parts = rawCookie.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const enc = new TextEncoder();
    const purposeKeyBytes = await crypto.subtle.importKey(
      "raw",
      enc.encode(baseSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const derivedHex = Array.from(
      new Uint8Array(
        await crypto.subtle.sign("HMAC", purposeKeyBytes, enc.encode("impersonation")),
      ),
    )
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const verifyKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(derivedHex),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expectedRaw = new Uint8Array(
      await crypto.subtle.sign("HMAC", verifyKey, enc.encode(encoded)),
    );
    const expectedB64Url = btoa(String.fromCharCode(...expectedRaw))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    if (sig.length !== expectedB64Url.length) return null;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) {
      diff |= sig.charCodeAt(i) ^ expectedB64Url.charCodeAt(i);
    }
    if (diff !== 0) return null;

    const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(b64);
    const payload = JSON.parse(json) as {
      targetUserId?: string;
      impersonatorId?: string;
      targetRole?: string;
      exp?: number;
    };
    if (
      !payload ||
      typeof payload.exp !== "number" ||
      payload.exp < Date.now() ||
      payload.impersonatorId !== actorId ||
      !payload.targetUserId
    ) {
      return null;
    }
    return { targetUserId: payload.targetUserId, targetRole: payload.targetRole };
  } catch {
    return null;
  }
}

export default auth(async (req) => {
  const { nextUrl } = req;

  // Strip client-supplied tenant & routing headers unconditionally to prevent header spoofing
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete("x-tenant-id");
  requestHeaders.delete("x-tenant-sig");
  requestHeaders.delete("x-tenant-subdomain");
  requestHeaders.delete("x-tenant-name");
  requestHeaders.delete("x-tenant-logo");
  requestHeaders.delete("x-tenant-currency");
  requestHeaders.delete("x-tenant-locale");
  requestHeaders.delete("x-url");

  const host = req.headers.get("host") || "";
  const parsedHost = parseValidatedHost(host);
  if (!parsedHost.valid) {
    return new NextResponse("Invalid Host header", { status: 400 });
  }
  const tenantSlug = parsedHost.tenantSlug;

  let tenant: {
    id: string;
    subdomain: string;
    saasStatus: string;
    name: string;
    logo: string | null;
    currency: string;
    locale: string;
  } | null = null;

  if (tenantSlug) {
    const now = Date.now();
    const cached = tenantCache.get(tenantSlug);

    if (cached && cached.expiresAt > now) {
      tenant = cached.tenant;
    } else {
      try {
        // Use explicit internal origin or validated local loopback to prevent Host-header SSRF
        const internalOrigin =
          process.env.INTERNAL_APP_URL ||
          (parsedHost.rootDomain === "localhost" || parsedHost.rootDomain === "127.0.0.1"
            ? `http://127.0.0.1:${parsedHost.port || process.env.PORT || 3000}`
            : process.env.VERCEL_URL
              ? `https://${process.env.VERCEL_URL}`
              : nextUrl.origin);

        const ts = String(now);
        const sig = await signTenantResolveRequest(tenantSlug, ts);
        const fetchHeaders: Record<string, string> = {};
        if (sig) {
          fetchHeaders["x-internal-resolve-ts"] = ts;
          fetchHeaders["x-internal-resolve-sig"] = sig;
        }
        const res = await fetch(
          `${internalOrigin}/api/tenant/resolve?subdomain=${encodeURIComponent(tenantSlug)}`,
          { headers: fetchHeaders },
        );

        if (res.ok) {
          const resolved = await res.json();
          tenant = resolved;

          if (tenantCache.size >= MAX_CACHE_SIZE) {
            const firstKey = tenantCache.keys().next().value;
            if (firstKey) tenantCache.delete(firstKey);
          }

          tenantCache.set(tenantSlug, {
            tenant: resolved,
            expiresAt: now + (resolved ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
          });
        }
      } catch (err) {
        console.error("Tenant lookup error in middleware:", err);
      }
    }
  }

  // Redirect if subdomain is invalid/does not exist in database (using allowlisted rootDomain)
  if (tenantSlug && !tenant) {
    const landingUrl = new URL("/", nextUrl.href);
    landingUrl.host = parsedHost.port
      ? `${parsedHost.rootDomain}:${parsedHost.port}`
      : parsedHost.rootDomain;
    return NextResponse.redirect(landingUrl);
  }

  // Check SaaS Account Status
  if (tenant && (tenant.saasStatus === "SUSPENDED" || tenant.saasStatus === "EXPIRED")) {
    return new NextResponse(
      `<html>
        <body style="font-family: sans-serif; background-color: #0f0f10; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;">
          <div style="text-align: center; border: 1px border #27272a; padding: 2rem; border-radius: 8px; background-color: #18181b; max-width: 450px;">
            <h1 style="color: #ef4444; margin-top: 0;">Access Suspended</h1>
            <p style="color: #a1a1aa; line-height: 1.6;">This gym portal is currently inactive or suspended due to billing. Please contact the gym manager or SaaS administrator.</p>
          </div>
        </body>
      </html>`,
      {
        status: 403,
        headers: { "Content-Type": "text/html" },
      },
    );
  }

  const isLoggedIn = !!req.auth;
  const jwtRole = req.auth?.user?.role;
  const mustResetPassword = Boolean(req.auth?.user?.passwordResetRequired);

  let effectiveRole = jwtRole;
  if (isLoggedIn && (jwtRole === "ADMIN" || jwtRole === "SUPER_ADMIN")) {
    const imp = await verifyImpersonationCookieEdge(
      req.cookies.get("impersonated_user_id")?.value,
      req.auth?.user?.id,
    );
    if (imp?.targetRole) {
      effectiveRole = imp.targetRole as any;
    }
  }

  const isApiAuthRoute = nextUrl.pathname.startsWith("/api/auth");
  const isPublicRoute = publicRoutes.includes(nextUrl.pathname as any);
  const isAuthRoute = authRoutes.includes(nextUrl.pathname as any);

  if (isApiAuthRoute) {
    return NextResponse.next();
  }

  // Enforce mandatory initial password reset across all authenticated routes
  if (isLoggedIn && mustResetPassword && nextUrl.pathname !== ROUTES.RESET_PASSWORD) {
    return NextResponse.redirect(new URL(ROUTES.RESET_PASSWORD, nextUrl));
  }

  if (
    isLoggedIn &&
    !mustResetPassword &&
    nextUrl.pathname === ROUTES.RESET_PASSWORD &&
    !nextUrl.searchParams.get("token")
  ) {
    return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
  }

  if (isAuthRoute) {
    if (isLoggedIn) {
      if (effectiveRole === "SUPER_ADMIN") {
        return NextResponse.redirect(new URL(ROUTES.SUPER_ADMIN, nextUrl));
      }
      if (effectiveRole === "ADMIN" || effectiveRole === "MANAGER") {
        return NextResponse.redirect(new URL(ROUTES.ADMIN, nextUrl));
      }
      if (effectiveRole === "RECEPTIONIST") {
        return NextResponse.redirect(new URL(ROUTES.RECEPTIONIST, nextUrl));
      }
      if (effectiveRole === "TRAINER") {
        return NextResponse.redirect(new URL(ROUTES.TRAINER, nextUrl));
      }
      if (effectiveRole === "MEMBER") return NextResponse.redirect(new URL(ROUTES.MEMBER, nextUrl));
      if (effectiveRole === "WORKER") return NextResponse.redirect(new URL(ROUTES.WORKER, nextUrl));
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (!isLoggedIn && !isPublicRoute) {
    return NextResponse.redirect(new URL(ROUTES.LOGIN, nextUrl));
  }

  if (isLoggedIn) {
    const path = nextUrl.pathname;

    if (path.startsWith("/super-admin") && effectiveRole !== "SUPER_ADMIN") {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (
      path.startsWith("/admin") &&
      effectiveRole !== "ADMIN" &&
      effectiveRole !== "MANAGER" &&
      effectiveRole !== "SUPER_ADMIN"
    ) {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (
      path.startsWith("/receptionist") &&
      effectiveRole !== "RECEPTIONIST" &&
      effectiveRole !== "ADMIN" &&
      effectiveRole !== "MANAGER" &&
      effectiveRole !== "SUPER_ADMIN"
    ) {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (
      path.startsWith("/trainer") &&
      effectiveRole !== "TRAINER" &&
      effectiveRole !== "ADMIN" &&
      effectiveRole !== "SUPER_ADMIN"
    ) {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (path.startsWith("/member") && effectiveRole !== "MEMBER") {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (
      path.startsWith("/worker") &&
      effectiveRole !== "WORKER" &&
      effectiveRole !== "ADMIN" &&
      effectiveRole !== "SUPER_ADMIN"
    ) {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
    if (
      path.startsWith("/kiosk") &&
      effectiveRole !== "RECEPTIONIST" &&
      effectiveRole !== "ADMIN" &&
      effectiveRole !== "MANAGER" &&
      effectiveRole !== "SUPER_ADMIN"
    ) {
      return NextResponse.redirect(new URL(ROUTES.DASHBOARD, nextUrl));
    }
  }

  // Inject verified & HMAC-signed tenant details and request url into stripped headers
  requestHeaders.set("x-url", nextUrl.pathname);
  if (tenant) {
    requestHeaders.set("x-tenant-id", tenant.id);
    const tenantSig = await signTenantContextHeader(tenant.id);
    if (tenantSig) {
      requestHeaders.set("x-tenant-sig", tenantSig);
    }
    requestHeaders.set("x-tenant-subdomain", tenant.subdomain);
    requestHeaders.set("x-tenant-name", tenant.name);
    requestHeaders.set("x-tenant-logo", tenant.logo || "");
    requestHeaders.set("x-tenant-currency", tenant.currency);
    requestHeaders.set("x-tenant-locale", tenant.locale);
  }

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
});

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
