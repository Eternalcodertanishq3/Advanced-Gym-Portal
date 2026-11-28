"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { getBranchContext } from "@/lib/action-utils";
import { auth } from "@/auth";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getAttendanceLogs(page = 1, limit = 10, search = "") {
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const { branchId, role, user } = await getBranchContext();

    const where: any = { deletedAt: null };

    if (role !== "SUPER_ADMIN" && user.tenantId) {
      where.tenantId = user.tenantId;
    }

    if (branchId) {
      where.member = {
        user: {
          branchId: branchId,
        },
      };
    }

    if (search) {
      where.member = {
        ...where.member,
        user: {
          ...where.member?.user,
          OR: [
            { firstName: { contains: search, mode: "insensitive" as const } },
            { lastName: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
            { phone: { contains: search, mode: "insensitive" as const } },
          ],
        },
      };
    }

    const [logs, total] = await Promise.all([
      prisma.attendance.findMany({
        where,
        include: {
          member: {
            include: {
              user: {
                select: { firstName: true, lastName: true, email: true, avatar: true },
              },
            },
          },
        },
        orderBy: { date: "desc" },
        skip,
        take: safeLimit,
      }),
      prisma.attendance.count({ where }),
    ]);

    return {
      success: true,
      data: {
        logs,
        pagination: {
          total,
          pages: Math.ceil(total / safeLimit),
          page,
          limit: safeLimit,
        },
      },
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkInMember(memberIdentifier: string) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }

  const trimmed = memberIdentifier?.trim();
  if (!trimmed) {
    return { success: false, error: "Member identifier is required" };
  }

  try {
    const now = new Date();
    // Normalize date column to UTC midnight to match @db.Date comparisons cleanly
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const cooldownWindow = new Date(now.getTime() - 60_000);
    const tenantId = session.user.tenantId;

    const targetMember = await prisma.member.findFirst({
      where: {
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { user: { tenantId } } : {}),
        OR: [{ id: trimmed }, { userId: trimmed }, { user: { phone: trimmed } }],
      },
      include: {
        user: {
          select: { id: true, firstName: true, lastName: true, branchId: true, tenantId: true },
        },
      },
    });

    if (!targetMember) {
      return { success: false, error: "Member not found" };
    }

    const effectiveTenantId = tenantId || targetMember.user.tenantId || "SUPER_ADMIN_BYPASS";

    const attendance = await withTenantRLS(effectiveTenantId, async (tx) => {
      // Row-level lock on member prevents concurrent duplicate check-in race conditions
      await tx.$executeRaw`SELECT id FROM members WHERE id = ${targetMember.id} FOR UPDATE`;

      const recentScan = await tx.attendance.findFirst({
        where: {
          memberId: targetMember.id,
          checkIn: { gte: cooldownWindow },
          deletedAt: null,
        },
      });
      if (recentScan) {
        return recentScan;
      }

      const activeSession = await tx.attendance.findFirst({
        where: {
          memberId: targetMember.id,
          date: today,
          checkOut: null,
          deletedAt: null,
        },
      });

      if (activeSession) {
        throw new Error("Member is already checked in today.");
      }

      return tx.attendance.create({
        data: {
          memberId: targetMember.id,
          userId: targetMember.userId,
          branchId: targetMember.user.branchId || session.user.branchId || null,
          tenantId: targetMember.user.tenantId || tenantId || null,
          date: today,
          checkIn: now,
          status: "PRESENT",
        },
      });
    });

    revalidatePath("/admin/attendance");
    revalidatePath("/admin/attendance/live");
    revalidatePath("/receptionist/check-in");

    const pushTenant = targetMember.user.tenantId || tenantId;
    if (pushTenant) {
      await triggerRealtimeEvent(`private-tenant-${pushTenant}`, "attendance:updated", {
        attendanceId: attendance.id,
        memberId: targetMember.id,
        memberName: `${targetMember.user.firstName} ${targetMember.user.lastName}`,
        action: "CHECK_IN",
        checkIn: attendance.checkIn.toISOString(),
      });
    }

    return { success: true, data: attendance };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkOutMember(attendanceId: string) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId;
    const existing = await prisma.attendance.findUnique({ where: { id: attendanceId } });
    if (!existing) return { success: false, error: "Attendance record not found" };

    if (
      session.user.role !== "SUPER_ADMIN" &&
      tenantId &&
      existing.tenantId &&
      existing.tenantId !== tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    const effectiveTenantId = tenantId || existing.tenantId || "SUPER_ADMIN_BYPASS";

    const attendance = await withTenantRLS(effectiveTenantId, async (tx) => {
      const record = await tx.attendance.findUnique({ where: { id: attendanceId } });
      if (!record) throw new Error("Attendance record not found");
      if (record.checkOut) return record;

      return tx.attendance.update({
        where: { id: attendanceId },
        data: { checkOut: new Date() },
      });
    });

    revalidatePath("/admin/attendance");
    revalidatePath("/admin/attendance/live");

    const pushTenant = existing.tenantId || tenantId;
    if (pushTenant) {
      await triggerRealtimeEvent(`private-tenant-${pushTenant}`, "attendance:updated", {
        attendanceId: attendance.id,
        action: "CHECK_OUT",
        checkOut: attendance.checkOut?.toISOString(),
      });
    }

    return { success: true, data: attendance };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Searches for a member by phone, member ID, or userId (for Kiosk & Receptionist mode).
 */
export async function searchMemberByPhone(query: string) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const trimmed = query?.trim();
    if (!trimmed || trimmed.length < 3) return { success: false, error: "Query too short" };

    const where: any = {
      deletedAt: null,
      OR: [{ user: { phone: { contains: trimmed } } }, { id: trimmed }, { userId: trimmed }],
    };

    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.user = { tenantId: session.user.tenantId };
    }

    const member = await prisma.member.findFirst({
      where,
      include: {
        user: { select: { firstName: true, lastName: true, avatar: true, phone: true } },
        subscription: { include: { plan: true } },
      },
    });

    if (!member) return { success: false, error: "Member not found" };

    return { success: true, data: member };
  } catch {
    return { success: false, error: "Search failed" };
  }
}
