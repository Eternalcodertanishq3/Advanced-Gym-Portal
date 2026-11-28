import { NextResponse } from "next/server";
import { prisma, runWithTenantContext } from "@/lib/prisma";
import { verifyActiveSession } from "@/lib/action-utils";
import { ImportMemberRowSchema } from "@/lib/validators";
import { bulkImportMembers, ImportMemberData } from "@/actions/admin/member-import-actions";
import Papa from "papaparse";
import { rateLimit } from "@/lib/rate-limit";
import { Gender } from "@prisma/client";

// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Secure Member CSV Import API
// ═══════════════════════════════════════════════════════════════

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 2000;

function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (!forwarded) return "anonymous";
  return forwarded.split(",")[0].trim() || "anonymous";
}

export async function POST(req: Request) {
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

    // 2. Rate Limiting (User + IP scoped)
    const ip = getClientIp(req);
    const limiter = await rateLimit(`api:import:${liveUser.id}:${ip}`, 3, 60);
    if (!limiter.success) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }

    const contentLength = Number(req.headers.get("content-length") || "0");
    if (contentLength > MAX_IMPORT_BYTES) {
      return NextResponse.json({ error: "Payload exceeds 5MB import limit" }, { status: 413 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const branchId = formData.get("branchId") as string | null;

    if (!file || typeof file.text !== "function") {
      return NextResponse.json({ error: "Missing CSV file" }, { status: 400 });
    }

    if (file.size > MAX_IMPORT_BYTES) {
      return NextResponse.json({ error: "CSV file exceeds 5MB size limit" }, { status: 400 });
    }

    const isCsvMime =
      file.type === "text/csv" ||
      file.type === "application/vnd.ms-excel" ||
      file.type === "text/plain" ||
      file.name.toLowerCase().endsWith(".csv");
    if (!isCsvMime) {
      return NextResponse.json({ error: "Only CSV files are allowed" }, { status: 400 });
    }

    if (!branchId) {
      return NextResponse.json({ error: "Missing target branchId" }, { status: 400 });
    }

    // 3. Verify Branch Ownership / Tenant Isolation
    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true, tenantId: true },
    });

    if (!branch || !branch.tenantId) {
      return NextResponse.json({ error: "Target branch not found" }, { status: 404 });
    }

    if (liveUser.role !== "SUPER_ADMIN" && branch.tenantId !== liveUser.tenantId) {
      return NextResponse.json(
        { error: "Forbidden: Cannot import into another tenant's branch" },
        { status: 403 },
      );
    }

    const csvText = await file.text();
    const parsed = Papa.parse(csvText, { header: true, skipEmptyLines: true });

    if (parsed.errors.length > 0) {
      return NextResponse.json(
        { error: "CSV parsing error: " + parsed.errors[0].message },
        { status: 400 },
      );
    }

    if (parsed.data.length > MAX_IMPORT_ROWS) {
      return NextResponse.json(
        { error: `Import exceeds maximum of ${MAX_IMPORT_ROWS} rows per batch.` },
        { status: 400 },
      );
    }

    const importData: ImportMemberData[] = [];
    const validationErrors: string[] = [];

    parsed.data.forEach((rawRow: any, idx: number) => {
      const candidate = {
        firstName: rawRow["First Name"] || rawRow["firstName"] || "",
        lastName: rawRow["Last Name"] || rawRow["lastName"] || "",
        email: rawRow["Email Address"] || rawRow["email"] || "",
        phone: rawRow["Phone Number"] || rawRow["phone"] || "",
        gender: rawRow["Gender"] || undefined,
        dateOfBirth: rawRow["Date of Birth"] || rawRow["dateOfBirth"] || undefined,
        bloodGroup: rawRow["Blood Group"] || rawRow["bloodGroup"] || undefined,
        address: rawRow["Address"] || rawRow["address"] || undefined,
        city: rawRow["City"] || undefined,
        state: rawRow["State"] || undefined,
        pincode: rawRow["Pincode"] || undefined,
      };

      const check = ImportMemberRowSchema.safeParse(candidate);
      if (!check.success) {
        validationErrors.push(`Row ${idx + 1}: ${check.error.errors[0].message}`);
        return;
      }

      importData.push({
        firstName: check.data.firstName,
        lastName: check.data.lastName,
        email: check.data.email,
        phone: check.data.phone || undefined,
        gender: check.data.gender as Gender | undefined,
        dateOfBirth: check.data.dateOfBirth,
        bloodGroup: check.data.bloodGroup,
        address: check.data.address,
        city: check.data.city,
        state: check.data.state,
        pincode: check.data.pincode,
      });
    });

    if (importData.length === 0) {
      return NextResponse.json(
        { error: validationErrors[0] || "No valid member rows found in CSV." },
        { status: 400 },
      );
    }

    // Bind verified tenantId into AsyncLocalStorage so Prisma scoping uses branch's tenant
    const result = await runWithTenantContext({ tenantId: branch.tenantId }, () =>
      bulkImportMembers(importData, branch.id),
    );

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json({
      ...result,
      validationSkipped: validationErrors.length,
      validationErrors: validationErrors.slice(0, 25),
    });
  } catch (error: unknown) {
    console.error("CSV import endpoint failure:", error);
    return NextResponse.json({ error: "Failed to process import" }, { status: 500 });
  }
}
