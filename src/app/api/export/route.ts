import { NextResponse } from "next/server";
import { prisma, runWithTenantContext } from "@/lib/prisma";
import { verifyActiveSession } from "@/lib/action-utils";
import { EXPORT_LIMITS } from "@/lib/constants";
import Papa from "papaparse";
import { rateLimit } from "@/lib/rate-limit";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Secure Member CSV Export API
// ═══════════════════════════════════════════════════════════════

function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (!forwarded) return "anonymous";
  return forwarded.split(",")[0].trim() || "anonymous";
}

function neutralizeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export async function GET(req: Request) {
  try {
    // 1. Live Auth & Role Check
    let liveUser: Awaited<ReturnType<typeof verifyActiveSession>>;
    try {
      liveUser = await verifyActiveSession();
    } catch {
      return NextResponse.json({ error: "Unauthorized access" }, { status: 401 });
    }

    if (liveUser.role !== "ADMIN" && liveUser.role !== "SUPER_ADMIN") {
      return NextResponse.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    if (liveUser.role !== "SUPER_ADMIN" && !liveUser.tenantId) {
      return NextResponse.json({ error: "Forbidden: Missing tenant context" }, { status: 403 });
    }

    // 2. Rate Limiting (User + IP scoped)
    const ip = getClientIp(req);
    const limiter = await rateLimit(`api:export:${liveUser.id}:${ip}`, 5, 60);
    if (!limiter.success) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }

    const { searchParams } = new URL(req.url);
    const branchId = searchParams.get("branchId");

    // 3. Strict Tenant Isolation & Branch Ownership Check
    const userFilter: Record<string, unknown> = {};
    if (liveUser.role !== "SUPER_ADMIN") {
      userFilter.tenantId = liveUser.tenantId;
    }

    if (branchId && branchId !== "ALL") {
      if (liveUser.role !== "SUPER_ADMIN") {
        const branch = await prisma.branch.findUnique({
          where: { id: branchId },
          select: { tenantId: true },
        });
        if (!branch || branch.tenantId !== liveUser.tenantId) {
          return NextResponse.json({ error: "Forbidden: Invalid branch access" }, { status: 403 });
        }
      }
      userFilter.branchId = branchId;
    }

    const maxRows =
      liveUser.role === "SUPER_ADMIN"
        ? EXPORT_LIMITS.SUPER_ADMIN_MAX_ROWS
        : EXPORT_LIMITS.ADMIN_MAX_ROWS;

    const members = (await runWithTenantContext(
      liveUser.role === "SUPER_ADMIN" ? { bypass: true } : { tenantId: liveUser.tenantId! },
      () =>
        prisma.member.findMany({
          where: {
            ...(liveUser.role !== "SUPER_ADMIN" ? { tenantId: liveUser.tenantId } : {}),
            user: userFilter,
          },
          take: maxRows,
          include: {
            user: {
              include: { branch: true },
            },
            subscription: {
              include: { plan: true },
            },
          },
          orderBy: { joinDate: "desc" },
        }),
    )) as any[];

    // 4. Formulate CSV dataset with Formula Injection Neutralization
    const records = members.map((m) => ({
      "Member ID": neutralizeCsvCell(m.id),
      "First Name": neutralizeCsvCell(m.user.firstName),
      "Last Name": neutralizeCsvCell(m.user.lastName),
      "Email Address": neutralizeCsvCell(m.user.email),
      "Phone Number": neutralizeCsvCell(m.user.phone || "N/A"),
      Branch: neutralizeCsvCell(m.user.branch?.name || "N/A"),
      Gender: neutralizeCsvCell(m.gender || "N/A"),
      "Date of Birth": m.dateOfBirth ? m.dateOfBirth.toISOString().split("T")[0] : "N/A",
      "Blood Group": neutralizeCsvCell(m.bloodGroup || "N/A"),
      "Join Date": m.joinDate.toISOString().split("T")[0],
      "Subscription Status": neutralizeCsvCell(m.subscription?.status || "NO_SUBSCRIPTION"),
      "Active Plan": neutralizeCsvCell(m.subscription?.plan?.name || "N/A"),
      Status: neutralizeCsvCell(m.status),
    }));

    const csvContent = Papa.unparse(records);

    return new NextResponse(csvContent, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="gymflow_members_${Date.now()}.csv"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch (error: unknown) {
    console.error("Member export failure:", error);
    return NextResponse.json({ error: "Failed to generate CSV export" }, { status: 500 });
  }
}
