"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { serializeData } from "@/lib/utils";
import { revalidatePath } from "next/cache";

export async function getReceptionistDashboardStats() {
  const session = await auth();
  if (
    !session?.user?.id ||
    (!hasPermission(session.user.role, "manage:members") &&
      !hasPermission(session.user.role, "manage:staff"))
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const tenantFilter =
      session.user.role !== "SUPER_ADMIN" && session.user.tenantId
        ? { tenantId: session.user.tenantId }
        : {};
    const branchFilter =
      session.user.role !== "SUPER_ADMIN" && session.user.branchId
        ? { branchId: session.user.branchId }
        : {};

    const [
      todayCheckIns,
      pendingPayments,
      todayClasses,
      newWalkIns,
      todayPaymentAgg,
      recentCheckInsRaw,
    ] = await Promise.all([
      prisma.attendance.count({
        where: { ...tenantFilter, ...branchFilter, date: { gte: today } },
      }),
      prisma.payment.count({ where: { ...tenantFilter, ...branchFilter, status: "PENDING" } }),
      prisma.gymClass.count({ where: { ...tenantFilter, ...branchFilter, isActive: true } }),
      prisma.member.count({
        where: {
          ...tenantFilter,
          ...(session.user.role !== "SUPER_ADMIN" && session.user.branchId
            ? { user: { branchId: session.user.branchId } }
            : {}),
          joinDate: { gte: today },
        },
      }),
      prisma.payment.aggregate({
        _sum: { total: true },
        where: { ...tenantFilter, ...branchFilter, status: "COMPLETED", createdAt: { gte: today } },
      }),
      prisma.attendance.findMany({
        where: { ...tenantFilter, ...branchFilter, date: { gte: today } },
        take: 5,
        orderBy: { checkIn: "desc" },
        include: {
          member: {
            include: { user: true },
          },
          user: {
            select: { firstName: true, lastName: true },
          },
        },
      }),
    ]);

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
  const session = await auth();
  if (
    !session?.user?.id ||
    (!hasPermission(session.user.role, "manage:members") &&
      !hasPermission(session.user.role, "manage:staff"))
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const pass = await prisma.visitorPass.create({
      data: {
        name: data.name,
        phone: data.phone,
        email: data.email,
        purpose: data.purpose,
        validUntil: data.validUntil,
        passCode: `GUEST-${Math.random().toString(36).substring(2, 8).toUpperCase()}`,
        createdBy: session.user.id,
        tenantId: session.user.tenantId || null,
      },
    });

    return { success: true, data: serializeData(pass) };
  } catch {
    return { success: false, error: "Failed to generate pass" };
  }
}

export async function getReceptionists(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:staff")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.user = { tenantId: session.user.tenantId };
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

    const [receptionists, total] = await Promise.all([
      prisma.receptionist.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          user: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.receptionist.count({ where }),
    ]);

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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:staff")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.user = { tenantId: session.user.tenantId };
    }

    const rec = await prisma.receptionist.findFirst({
      where,
      include: { user: true },
    });
    if (!rec) return { success: false, error: "Receptionist not found" };
    return { success: true, data: serializeData(rec) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createReceptionist(data: any) {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:staff")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const bcrypt = require("bcryptjs");
    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );
    const tenantId = session.user.tenantId || null;
    const { withTenantRLS } = await import("@/lib/rls");

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const existing = await tx.user.findFirst({
        where: {
          OR: [{ email: data.email }, ...(data.phone ? [{ phone: data.phone }] : [])],
        },
      });
      if (existing) throw new Error("A user with this email or phone already exists.");

      const user = await tx.user.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          phone: data.phone,
          password: hashedPassword,
          role: "RECEPTIONIST",
          status: "ACTIVE",
          passwordResetRequired: true,
          tenantId,
          branchId: session.user.branchId || null,
        },
      });

      const rec = await tx.receptionist.create({
        data: {
          userId: user.id,
          shiftStart: data.shiftStart || "06:00",
          shiftEnd: data.shiftEnd || "22:00",
          salary: data.salary,
        },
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
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.role, "manage:staff")) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || null;
    const existing = await prisma.receptionist.findFirst({
      where: {
        id,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { user: { tenantId } } : {}),
      },
    });
    if (!existing) {
      return { success: false, error: "Receptionist not found" };
    }

    const { withTenantRLS } = await import("@/lib/rls");

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      return tx.receptionist.update({
        where: { id: existing.id },
        data: {
          shiftStart: data.shiftStart,
          shiftEnd: data.shiftEnd,
          salary: data.salary,
          isActive: data.isActive,
          user: {
            update: {
              firstName: data.firstName,
              lastName: data.lastName,
              email: data.email,
              phone: data.phone,
            },
          },
        },
        include: { user: true },
      });
    });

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
