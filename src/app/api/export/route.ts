import { NextResponse } from "next/server";
import { prisma, runWithTenantContext } from "@/lib/prisma";
import { requireActionContext, extractClientIp } from "@/lib/action-utils";
import { EXPORT_LIMITS } from "@/lib/constants";
import Papa from "papaparse";
import { rateLimit } from "@/lib/rate-limit";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Secure Member CSV Export API
// ═══════════════════════════════════════════════════════════════

function neutralizeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  // Prefix formula triggers even when preceded by leading whitespace or control characters
  if (/^[\s\u0000-\u0020]*[=+\-@]/.test(str) || /^[\t\r\n]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export async function GET(req: Request) {
  try {
    // 1. Live Auth, Role & Tenant Check
    let ctx: Awaited<ReturnType<typeof requireActionContext>>;
    try {
      ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    } catch {
      return NextResponse.json({ error: "Unauthorized access" }, { status: 401 });
    }

    // 2. Fail-closed Rate Limiting (User + IP scoped)
    const ip = extractClientIp(req.headers);
    const limiter = await rateLimit(`api:export:${ctx.userId}:${ip}`, 5, 60, {
      failClosed: true,
    });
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
    if (ctx.role !== "SUPER_ADMIN") {
      userFilter.tenantId = ctx.tenantId;
    }

    if (branchId && branchId !== "ALL") {
      if (ctx.role !== "SUPER_ADMIN") {
        const branch = await prisma.branch.findUnique({
          where: { id: branchId },
          select: { tenantId: true },
        });
        if (!branch || branch.tenantId !== ctx.tenantId) {
          return NextResponse.json({ error: "Forbidden: Invalid branch access" }, { status: 403 });
        }
      }
      userFilter.branchId = branchId;
    }

    const maxRows =
      ctx.role === "SUPER_ADMIN"
        ? EXPORT_LIMITS.SUPER_ADMIN_MAX_ROWS
        : EXPORT_LIMITS.ADMIN_MAX_ROWS;

    const members = await runWithTenantContext(
      ctx.role === "SUPER_ADMIN" ? { bypass: true } : { tenantId: ctx.tenantId! },
      () =>
        prisma.member.findMany({
          where: {
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId } : {}),
            user: userFilter,
          },
          take: maxRows,
          select: {
            id: true,
            gender: true,
            dateOfBirth: true,
            bloodGroup: true,
            joinDate: true,
            status: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                branch: { select: { name: true } },
              },
            },
            subscription: {
              select: {
                status: true,
                plan: { select: { name: true } },
              },
            },
          },
          orderBy: { joinDate: "desc" },
        }),
    );

    // 4. Formulate CSV dataset with Formula Injection Neutralization & null guards
    const records = members.map((m) => ({
      "Member ID": neutralizeCsvCell(m.id),
      "First Name": neutralizeCsvCell(m.user?.firstName || "N/A"),
      "Last Name": neutralizeCsvCell(m.user?.lastName || "N/A"),
      "Email Address": neutralizeCsvCell(m.user?.email || "N/A"),
      "Phone Number": neutralizeCsvCell(m.user?.phone || "N/A"),
      Branch: neutralizeCsvCell(m.user?.branch?.name || "N/A"),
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
