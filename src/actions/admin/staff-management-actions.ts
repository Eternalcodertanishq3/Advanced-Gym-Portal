"use server";

import { requireActionContext, type ActionContext } from "@/lib/action-utils";
import { hasPermission } from "@/lib/permissions";
import { SECURITY } from "@/lib/constants";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";
import { z } from "zod";

const SAFE_USER_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  avatar: true,
  role: true,
  status: true,
  branchId: true,
  tenantId: true,
} as const;

const CreateStaffSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().max(25).optional().nullable(),
  department: z.string().trim().max(60).optional(),
  shiftStart: z.string().trim().max(10).optional(),
  shiftEnd: z.string().trim().max(10).optional(),
  salary: z.coerce.number().finite().min(0).max(100_000_000).optional().nullable(),
});

const UpdateStaffSchema = CreateStaffSchema.partial().extend({
  isActive: z.boolean().optional(),
});

async function requireStaffAccess(): Promise<ActionContext> {
  const ctx = await requireActionContext();
  if (!hasPermission(ctx.role, "manage:staff")) {
    throw new Error("Unauthorized");
  }
  return ctx;
}

export async function getStaff(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireStaffAccess();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
      whereClause.user = { tenantId: ctx.tenantId! };
    }
    if (search) {
      whereClause.user = {
        ...whereClause.user,
        OR: [
          { firstName: { contains: search, mode: "insensitive" } },
          { lastName: { contains: search, mode: "insensitive" } },
          { email: { contains: search, mode: "insensitive" } },
        ],
      };
    }

    const [workers, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.worker.findMany({
          where: whereClause,
          include: {
            user: {
              select: { firstName: true, lastName: true, email: true, avatar: true, phone: true },
            },
          },
          orderBy: { joiningDate: "desc" },
          skip,
          take: safeLimit,
        }),
        tx.worker.count({ where: whereClause }),
      ]),
    );

    return {
      success: true,
      data: serializeData({
        staff: workers,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      }),
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Fetches attendance records for staff members.
 */
export async function getStaffAttendance(limit = 20) {
  try {
    const ctx = await requireStaffAccess();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const where: any = {
      user: { role: { not: "MEMBER" } },
    };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const attendance = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.attendance.findMany({
        where,
        include: {
          user: { select: { firstName: true, lastName: true, role: true, avatar: true } },
        },
        orderBy: { date: "desc" },
        take: safeLimit,
      }),
    );

    return { success: true, data: serializeData(attendance) };
  } catch {
    return { success: false, error: "Failed to load staff attendance" };
  }
}

export async function getStaffById(id: string) {
  try {
    const ctx = await requireStaffAccess();
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.user = { tenantId: ctx.tenantId! };
    }

    const worker = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.worker.findFirst({
        where,
        include: { user: { select: SAFE_USER_SELECT } },
      }),
    );
    if (!worker) return { success: false, error: "Staff member not found" };
    return { success: true, data: serializeData(worker) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createStaff(data: any) {
  try {
    const ctx = await requireStaffAccess();
    const parsed = CreateStaffSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;
    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );
    const tenantId = ctx.tenantId;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.user.findFirst({
        where: {
          OR: [{ email: input.email }, ...(input.phone ? [{ phone: input.phone }] : [])],
        },
        select: { id: true },
      });
      if (existing) throw new Error("A user with this email or phone already exists.");

      const user = await tx.user.create({
        data: {
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone ?? undefined,
          password: hashedPassword,
          role: "WORKER",
          status: "ACTIVE",
          passwordResetRequired: true,
          tenantId,
          branchId: ctx.branchId || null,
        },
        select: SAFE_USER_SELECT,
      });

      const worker = await tx.worker.create({
        data: {
          userId: user.id,
          tenantId,
          department: input.department || "GENERAL",
          shiftStart: input.shiftStart || "06:00",
          shiftEnd: input.shiftEnd || "22:00",
          salary: input.salary ?? undefined,
        },
        include: { user: { select: SAFE_USER_SELECT } },
      });

      return worker;
    });

    revalidatePath("/admin/staff");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error creating staff:", error);
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { success: false, error: "Email or phone number already exists." };
    }
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to onboard staff",
    };
  }
}

export async function updateStaff(id: string, data: any) {
  try {
    const ctx = await requireStaffAccess();
    const parsed = UpdateStaffSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.worker.findFirst({
        where: {
          id,
          ...(ctx.role !== "SUPER_ADMIN"
            ? { tenantId: ctx.tenantId!, user: { tenantId: ctx.tenantId! } }
            : {}),
        },
        select: { id: true },
      });
      if (!existing) return null;

      return tx.worker.update({
        where: { id: existing.id },
        data: {
          ...(input.department !== undefined ? { department: input.department } : {}),
          ...(input.shiftStart !== undefined ? { shiftStart: input.shiftStart } : {}),
          ...(input.shiftEnd !== undefined ? { shiftEnd: input.shiftEnd } : {}),
          ...(input.salary !== undefined ? { salary: input.salary } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          user: {
            update: {
              ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
              ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
              ...(input.email !== undefined ? { email: input.email } : {}),
              ...(input.phone !== undefined ? { phone: input.phone } : {}),
            },
          },
        },
        include: { user: { select: SAFE_USER_SELECT } },
      });
    });

    if (!result) return { success: false, error: "Staff member not found" };

    revalidatePath("/admin/staff");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error updating staff:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to update staff",
    };
  }
}
