"use server";

import { prisma as db } from "@/lib/prisma";
import { Role, UserStatus, MemberStatus, Gender } from "@prisma/client";
import bcrypt from "bcryptjs";
import { auth } from "@/auth";
import { SECURITY } from "@/lib/constants";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

export type ImportMemberData = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  gender?: Gender;
  dateOfBirth?: string;
  bloodGroup?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
};

const BATCH_SIZE = 100;

export async function bulkImportMembers(data: ImportMemberData[], branchId: string) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || null;

    if (branchId) {
      const branch = await db.branch.findUnique({
        where: { id: branchId },
        select: { id: true, tenantId: true },
      });
      if (!branch) {
        return { success: false, error: "Selected branch not found" };
      }
      if (
        session.user.role !== "SUPER_ADMIN" &&
        tenantId &&
        branch.tenantId &&
        branch.tenantId !== tenantId
      ) {
        return { success: false, error: "Forbidden: Branch does not belong to your gym" };
      }
    }

    const defaultPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );

    const results = {
      total: data.length,
      success: 0,
      failed: 0,
      duplicates: 0,
      errors: [] as string[],
    };

    for (let i = 0; i < data.length; i += BATCH_SIZE) {
      const batch = data.slice(i, i + BATCH_SIZE);

      const candidateEmails = batch
        .map((r) => r.email?.trim().toLowerCase())
        .filter(Boolean) as string[];
      const candidatePhones = batch.map((r) => r.phone?.trim()).filter(Boolean) as string[];

      await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
        const existingUsers = await tx.user.findMany({
          where: {
            OR: [
              ...(candidateEmails.length > 0 ? [{ email: { in: candidateEmails } }] : []),
              ...(candidatePhones.length > 0 ? [{ phone: { in: candidatePhones } }] : []),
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

        for (const item of batch) {
          try {
            const email = item.email?.trim().toLowerCase();
            const firstName = item.firstName?.trim();
            const lastName = item.lastName?.trim();
            const phone = item.phone?.trim();

            if (!email || !firstName || !lastName) {
              results.failed++;
              results.errors.push(
                `Row ${i + batch.indexOf(item) + 1}: Missing mandatory fields (Email, FirstName, or LastName)`,
              );
              continue;
            }

            if (knownEmails.has(email) || (phone && knownPhones.has(phone))) {
              results.duplicates++;
              continue;
            }

            let gender: Gender | null = null;
            if (item.gender) {
              const cleanGender = item.gender.toString().trim().toUpperCase();
              if (cleanGender === "MALE" || cleanGender === "M") gender = Gender.MALE;
              else if (cleanGender === "FEMALE" || cleanGender === "F") gender = Gender.FEMALE;
              else gender = Gender.OTHER;
            }

            let dob: Date | null = null;
            if (item.dateOfBirth) {
              const parsedDate = new Date(item.dateOfBirth);
              if (!isNaN(parsedDate.getTime())) dob = parsedDate;
            }

            await tx.user.create({
              data: {
                email,
                phone,
                password: defaultPassword,
                firstName,
                lastName,
                role: Role.MEMBER,
                status: UserStatus.ACTIVE,
                branchId,
                tenantId,
                passwordResetRequired: true,
                member: {
                  create: {
                    tenantId,
                    gender,
                    dateOfBirth: dob,
                    bloodGroup: item.bloodGroup?.trim(),
                    address: item.address?.trim(),
                    city: item.city?.trim(),
                    state: item.state?.trim(),
                    pincode: item.pincode?.trim(),
                    status: MemberStatus.ACTIVE,
                    joinDate: new Date(),
                  },
                },
              },
            });

            knownEmails.add(email);
            if (phone) knownPhones.add(phone);
            results.success++;
          } catch (err: any) {
            results.failed++;
            results.errors.push(`Row ${i + batch.indexOf(item) + 1}: ${err.message}`);
          }
        }
      });
    }

    try {
      await db.auditLog.create({
        data: {
          userId: session.user.id,
          tenantId,
          action: "IMPORT",
          entityType: "MEMBER_BATCH",
          newValue: {
            total: results.total,
            success: results.success,
            failed: results.failed,
            duplicates: results.duplicates,
            branchId,
          },
        },
      });
    } catch (logErr) {
      console.error("Failed to create audit log for import:", logErr);
    }

    revalidatePath("/admin/members");
    return { success: true, results };
  } catch (error: unknown) {
    console.error("Bulk import failed:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
