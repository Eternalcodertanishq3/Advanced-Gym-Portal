"use server";
// Force IDE re-evaluation
import { revalidatePath } from "next/cache";
import { SECURITY } from "@/lib/constants";
import { Role } from "@prisma/client";
import { ensureSuperAdmin, recordAudit } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { z } from "zod";

const SAFE_STAFF_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  branchId: true,
  tenantId: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

function pickSafeUserAudit(user: Record<string, any> | null | undefined) {
  if (!user) return undefined;
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    role: user.role,
    status: user.status,
    branchId: user.branchId,
    tenantId: user.tenantId,
  };
}

const InviteStaffSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().min(5).max(20),
  role: z.nativeEnum(Role),
  branchId: z.string().trim().optional(),
  tenantId: z.string().trim().optional(),
});

const UpdateStaffSchema = z.object({
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
  email: z.string().trim().email().toLowerCase().optional(),
  phone: z.string().trim().min(5).max(20).optional(),
  role: z.nativeEnum(Role).optional(),
  status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED"]).optional(),
  branchId: z.string().trim().nullable().optional(),
});

export async function getStaff() {
  try {
    await ensureSuperAdmin();
    const staff = await withTenantRLS("SUPER_ADMIN_BYPASS", (tx) =>
      tx.user.findMany({
        where: {
          role: {
            in: [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPTIONIST, Role.TRAINER, Role.WORKER],
          },
        },
        select: {
          ...SAFE_STAFF_SELECT,
          branch: {
            select: { name: true },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
    );

    const mappedStaff = staff.map((user) => ({
      id: user.id,
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
      role: user.role,
      status: user.status,
      branchName: user.branch?.name || "Global / Unassigned",
      branchId: user.branchId,
      lastActive: user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleDateString() : "Never",
    }));

    return { success: true, staff: mappedStaff };
  } catch (error: unknown) {
    console.error("Failed to fetch staff:", error);
    return { success: false, error: "Failed to load staff members" };
  }
}

export async function inviteStaff(data: {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: Role;
  branchId?: string;
  tenantId?: string;
}) {
  try {
    const superAdmin = await ensureSuperAdmin();
    const parsed = InviteStaffSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;
    const normalizedBranchId = !input.branchId || input.branchId === "none" ? null : input.branchId;

    const outcome = await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
      const existing = await tx.user.findFirst({
        where: { OR: [{ email: input.email }, { phone: input.phone }] },
        select: { id: true },
      });

      if (existing) {
        return { error: "User with this email or phone already exists" as const };
      }

      let resolvedTenantId: string | null = input.tenantId || null;
      if (normalizedBranchId) {
        const branch = await tx.branch.findUnique({
          where: { id: normalizedBranchId },
          select: { id: true, tenantId: true },
        });
        if (!branch) {
          return { error: "Selected branch not found" as const };
        }
        if (resolvedTenantId && branch.tenantId && branch.tenantId !== resolvedTenantId) {
          return { error: "Branch does not belong to selected tenant" as const };
        }
        resolvedTenantId = resolvedTenantId || branch.tenantId || null;
      }

      if (input.role !== "SUPER_ADMIN" && !resolvedTenantId) {
        return { error: "Tenant association is required for non-super-admin staff" as const };
      }

      const tempPassword = crypto.randomBytes(9).toString("base64url");
      const hashedPassword = await bcrypt.hash(tempPassword, SECURITY.BCRYPT_ROUNDS);

      const user = await tx.user.create({
        data: {
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          password: hashedPassword,
          role: input.role,
          status: "ACTIVE",
          passwordResetRequired: true,
          branchId: normalizedBranchId,
          tenantId: resolvedTenantId,
        },
        select: SAFE_STAFF_SELECT,
      });

      if (input.role === "TRAINER") {
        await tx.trainer.create({ data: { userId: user.id, tenantId: resolvedTenantId } });
      } else if (input.role === "RECEPTIONIST") {
        await tx.receptionist.create({ data: { userId: user.id, tenantId: resolvedTenantId } });
      } else if (input.role === "ADMIN") {
        await tx.admin.create({ data: { userId: user.id, tenantId: resolvedTenantId } });
      } else if (input.role === "SUPER_ADMIN") {
        await tx.superAdmin.create({ data: { userId: user.id } });
      } else if (input.role === "WORKER") {
        await tx.worker.create({ data: { userId: user.id, tenantId: resolvedTenantId } });
      }

      return { user, tempPassword, resolvedTenantId };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    await recordAudit({
      userId: superAdmin.id,
      tenantId: outcome.resolvedTenantId,
      action: "CREATE",
      entityType: "USER_STAFF",
      entityId: outcome.user.id,
      newValue: pickSafeUserAudit(outcome.user),
    });

    revalidatePath("/super-admin/admins");
    return { success: true, user: outcome.user, tempPassword: outcome.tempPassword };
  } catch (error: unknown) {
    console.error("Failed to invite staff:", error);
    return { success: false, error: "Failed to invite staff member" };
  }
}

export async function updateStaff(
  id: string,
  data: Partial<{
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    role: Role;
    status: "ACTIVE" | "INACTIVE" | "SUSPENDED";
    branchId: string;
  }>,
) {
  try {
    const superAdmin = await ensureSuperAdmin();
    const parsed = UpdateStaffSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;
    const branchIdUpdate =
      input.branchId === undefined ? undefined : input.branchId === "none" ? null : input.branchId;

    const { oldUser, user } = await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
      const prev = await tx.user.findUnique({ where: { id }, select: SAFE_STAFF_SELECT });
      const updated = await tx.user.update({
        where: { id },
        data: {
          ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
          ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(branchIdUpdate !== undefined ? { branchId: branchIdUpdate } : {}),
        },
        select: SAFE_STAFF_SELECT,
      });
      return { oldUser: prev, user: updated };
    });

    await recordAudit({
      userId: superAdmin.id,
      tenantId: user.tenantId,
      action: "UPDATE",
      entityType: "USER_STAFF",
      entityId: id,
      oldValue: pickSafeUserAudit(oldUser),
      newValue: pickSafeUserAudit(user),
    });
    revalidatePath("/super-admin/admins");
    return { success: true, user };
  } catch (error: unknown) {
    console.error("Failed to update staff:", error);
    return { success: false, error: "Failed to update staff member" };
  }
}

export async function deleteStaff(id: string) {
  try {
    const superAdmin = await ensureSuperAdmin();
    const oldUser = await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
      const prev = await tx.user.findUnique({ where: { id }, select: SAFE_STAFF_SELECT });
      await tx.user.update({
        where: { id },
        data: { status: "INACTIVE" },
      });
      return prev;
    });

    await recordAudit({
      userId: superAdmin.id,
      tenantId: oldUser?.tenantId ?? null,
      action: "DELETE",
      entityType: "USER_STAFF",
      entityId: id,
      oldValue: pickSafeUserAudit(oldUser),
      newValue: { status: "INACTIVE" },
    });
    revalidatePath("/super-admin/admins");
    return { success: true };
  } catch (error: unknown) {
    console.error("Failed to delete staff:", error);
    return { success: false, error: "Failed to delete staff member" };
  }
}
