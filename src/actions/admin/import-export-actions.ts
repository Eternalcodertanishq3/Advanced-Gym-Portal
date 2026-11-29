"use server";

import { hasPermission } from "@/lib/permissions";
import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { SECURITY } from "@/lib/constants";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";

export interface ImportMemberRow {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  planName?: string;
  gender?: "MALE" | "FEMALE" | "OTHER";
}

/**
 * Bulk imports members from structured CSV data with ACID transaction safety.
 */
export async function bulkImportMembers(rows: ImportMemberRow[]) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:members")) {
      return { success: false, error: "Unauthorized access" };
    }

    if (!rows || rows.length === 0) {
      return { success: false, error: "No member records provided for import" };
    }

    const boundedRows = rows.slice(0, 200);
    const { branchId } = await getBranchContext();
    const tenantId = ctx.tenantId;

    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );
    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      let importedCount = 0;
      let skippedCount = 0;
      const errors: string[] = [];

      const emails = boundedRows.map((r) => r.email?.trim().toLowerCase()).filter(Boolean);
      const phones = boundedRows.map((r) => r.phone?.trim()).filter(Boolean);
      const existingUsers = await tx.user.findMany({
        where: {
          OR: [
            ...(emails.length > 0 ? [{ email: { in: emails } }] : []),
            ...(phones.length > 0 ? [{ phone: { in: phones } }] : []),
          ],
        },
        select: { email: true, phone: true },
      });
      const knownEmails = new Set(
        existingUsers.map((u: { email: string }) => u.email.toLowerCase()),
      );
      const knownPhones = new Set(
        existingUsers.map((u: { phone: string | null }) => u.phone).filter(Boolean),
      );

      for (const row of boundedRows) {
        const email = row.email?.trim().toLowerCase();
        const phone = row.phone?.trim();
        if (!email || !row.firstName || !phone) {
          skippedCount++;
          errors.push(`Row missing required fields: ${row.email || row.firstName || "Unknown"}`);
          continue;
        }

        if (knownEmails.has(email) || knownPhones.has(phone)) {
          skippedCount++;
          continue;
        }

        const user = await tx.user.create({
          data: {
            firstName: row.firstName,
            lastName: row.lastName || "",
            email,
            phone,
            password: hashedPassword,
            role: "MEMBER",
            status: "ACTIVE",
            branchId,
            tenantId,
            passwordResetRequired: true,
          },
        });

        await tx.member.create({
          data: {
            userId: user.id,
            tenantId,
            gender: row.gender || "OTHER",
            joinDate: new Date(),
            status: "ACTIVE",
          },
        });

        knownEmails.add(email);
        knownPhones.add(phone);
        importedCount++;
      }

      return { importedCount, skippedCount, errors };
    });

    revalidatePath("/admin/members");
    return { success: true, data: result };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Bulk member import failed",
    };
  }
}

/**
 * Generates structured member export data in JSON format for CSV/Excel streaming.
 */
export async function exportMembersData() {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:members")) {
      return { success: false, error: "Unauthorized access" };
    }

    const { branchId } = await getBranchContext();
    const where: any = { deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }
    if (branchId) {
      where.user = { branchId };
    }

    const members = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findMany({
        where,
        take: 1000,
        orderBy: { joinDate: "desc" },
        include: {
          user: {
            select: { firstName: true, lastName: true, email: true, phone: true, status: true },
          },
          subscription: { include: { plan: { select: { name: true, price: true } } } },
        },
      }),
    );

    const exportRows = members.map((m) => ({
      id: m.id,
      name: `${m.user.firstName} ${m.user.lastName}`,
      email: m.user.email,
      phone: m.user.phone || "",
      plan: m.subscription?.plan?.name || "No Active Plan",
      status: m.status,
      joinDate: m.joinDate.toISOString().split("T")[0],
    }));

    return { success: true, data: serializeData(exportRows) };
  } catch (error: unknown) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to export member records",
    };
  }
}
