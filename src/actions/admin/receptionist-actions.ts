"use server";

import { requireActionContext } from "@/lib/action-utils";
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

const CreateReceptionistSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().email().toLowerCase(),
  phone: z.string().trim().max(25).optional().nullable(),
  shiftStart: z.string().trim().max(10).optional(),
  shiftEnd: z.string().trim().max(10).optional(),
  salary: z.coerce.number().finite().min(0).max(100_000_000).optional().nullable(),
});

const UpdateReceptionistSchema = CreateReceptionistSchema.partial().extend({
  isActive: z.boolean().optional(),
});

export async function getReceptionistDashboardStats() {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:members") && !hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }

    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const tenantFilter = ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {};
    const branchFilter =
      ctx.role !== "SUPER_ADMIN" && ctx.branchId ? { branchId: ctx.branchId } : {};

    const [
      todayCheckIns,
      pendingPayments,
      todayClasses,
      newWalkIns,
      todayPaymentAgg,
      recentCheckInsRaw,
    ] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.attendance.count({
          where: { ...tenantFilter, ...branchFilter, date: { gte: today } },
        }),
        tx.payment.count({ where: { ...tenantFilter, ...branchFilter, status: "PENDING" } }),
        tx.gymClass.count({ where: { ...tenantFilter, ...branchFilter, isActive: true } }),
        tx.member.count({
          where: {
            ...tenantFilter,
            ...(ctx.role !== "SUPER_ADMIN" && ctx.branchId
              ? { user: { branchId: ctx.branchId } }
              : {}),
            joinDate: { gte: today },
          },
        }),
        tx.payment.aggregate({
          _sum: { total: true },
          where: {
            ...tenantFilter,
            ...branchFilter,
            status: "COMPLETED",
            createdAt: { gte: today },
          },
        }),
        tx.attendance.findMany({
          where: { ...tenantFilter, ...branchFilter, date: { gte: today } },
          take: 5,
          orderBy: { checkIn: "desc" },
          include: {
            member: {
              include: { user: { select: { firstName: true, lastName: true } } },
            },
            user: {
              select: { firstName: true, lastName: true },
            },
          },
        }),
      ]),
    );

    const todayCollection = Number(todayPaymentAgg._sum.total || 0);
    const recentCheckIns = recentCheckInsRaw.map((a) => {
      const person = a.member?.user || a.user;
      return {
        id: a.id,
        name: person ? `${person.firstName} ${person.lastName}`.trim() : "Unknown",
        time: a.date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
        status: "checked-in",
      };
    });

    return {
      success: true,
      data: serializeData({
        todayCheckIns,
        pendingPayments,
        todayClasses,
        todayCollection,
        recentCheckIns,
        newWalkIns,
      }),
    };
  } catch (error: unknown) {
    console.error("Error fetching receptionist stats:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch stats",
    };
  }
}

/**
 * Generates a temporary visitor pass.
 */
export async function generateVisitorPass(data: {
  name: string;
  phone: string;
  email?: string;
  purpose: string;
  validUntil: Date;
}) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:members") && !hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }

    const pass = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.visitorPass.create({
        data: {
          name: data.name,
          phone: data.phone,
          email: data.email,
          purpose: data.purpose,
          validUntil: data.validUntil,
          passCode: `GUEST-${Math.random().toString(36).substring(2, 8).toUpperCase()}`,
          createdBy: ctx.userId,
          tenantId: ctx.tenantId,
        },
      }),
    );

    return { success: true, data: serializeData(pass) };
  } catch {
    return { success: false, error: "Failed to generate pass" };
  }
}

export async function getReceptionists(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.user = { tenantId: ctx.tenantId! };
    }

    if (search) {
      where.user = {
        ...where.user,
        OR: [
          { firstName: { contains: search, mode: "insensitive" as const } },
          { lastName: { contains: search, mode: "insensitive" as const } },
          { email: { contains: search, mode: "insensitive" as const } },
        ],
      };
    }

    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const [receptionists, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.receptionist.findMany({
          where,
          skip,
          take: safeLimit,
          include: {
            user: { select: SAFE_USER_SELECT },
          },
          orderBy: { createdAt: "desc" },
        }),
        tx.receptionist.count({ where }),
      ]),
    );

    return {
      success: true,
      data: serializeData(receptionists),
      meta: {
        total,
        page,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching receptionists:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) || "Failed to fetch receptionists",
    };
  }
}

export async function getReceptionistById(id: string) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }

    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.user = { tenantId: ctx.tenantId! };
    }

    const rec = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.receptionist.findFirst({
        where,
        include: { user: { select: SAFE_USER_SELECT } },
      }),
    );
    if (!rec) return { success: false, error: "Receptionist not found" };
    return { success: true, data: serializeData(rec) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createReceptionist(data: any) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }
    const parsed = CreateReceptionistSchema.safeParse(data);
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
          role: "RECEPTIONIST",
          status: "ACTIVE",
          passwordResetRequired: true,
          tenantId,
          branchId: ctx.branchId || null,
        },
        select: SAFE_USER_SELECT,
      });

      const rec = await tx.receptionist.create({
        data: {
          userId: user.id,
          tenantId,
          shiftStart: input.shiftStart || "06:00",
          shiftEnd: input.shiftEnd || "22:00",
          salary: input.salary ?? undefined,
        },
        include: { user: { select: SAFE_USER_SELECT } },
      });

      return rec;
    });

    revalidatePath("/admin/receptionists");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error creating receptionist:", error);
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { success: false, error: "Email or phone number already exists." };
    }
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to onboard staff",
    };
  }
}

export async function updateReceptionist(id: string, data: any) {
  try {
    const ctx = await requireActionContext();
    if (!hasPermission(ctx.role, "manage:staff")) {
      return { success: false, error: "Unauthorized" };
    }
    const parsed = UpdateReceptionistSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.receptionist.findFirst({
        where: {
          id,
          ...(ctx.role !== "SUPER_ADMIN"
            ? { tenantId: ctx.tenantId!, user: { tenantId: ctx.tenantId! } }
            : {}),
        },
        select: { id: true },
      });
      if (!existing) return null;

      return tx.receptionist.update({
        where: { id: existing.id },
        data: {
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

    if (!result) {
      return { success: false, error: "Receptionist not found" };
    }

    revalidatePath("/admin/receptionists");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error updating receptionist:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to update staff",
    };
  }
}
