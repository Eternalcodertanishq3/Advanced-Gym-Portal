"use server";

import { revalidatePath } from "next/cache";
import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getAttendanceLogs(page = 1, limit = 10, search = "") {
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const ctx = await requireActionContext([
      "SUPER_ADMIN",
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
    ]);
    const { branchId } = await getBranchContext();

    const where: any = { deletedAt: null };

    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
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

    const [logs, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.attendance.findMany({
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
        tx.attendance.count({ where }),
      ]),
    );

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
  const trimmed = memberIdentifier?.trim();
  if (!trimmed) {
    return { success: false, error: "Member identifier is required" };
  }

  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const now = new Date();
    // Normalize date column to UTC midnight to match @db.Date comparisons cleanly
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const cooldownWindow = new Date(now.getTime() - 60_000);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const targetMember = await tx.member.findFirst({
        where: {
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
          OR: [{ id: trimmed }, { userId: trimmed }, { user: { phone: trimmed } }],
        },
        include: {
          user: {
            select: { id: true, firstName: true, lastName: true, branchId: true, tenantId: true },
          },
          subscription: {
            select: { status: true, endDate: true },
          },
        },
      });

      if (!targetMember) {
        return { error: "Member not found" as const };
      }

      if (
        ctx.role !== "SUPER_ADMIN" &&
        targetMember.tenantId !== ctx.tenantId &&
        targetMember.user.tenantId !== ctx.tenantId
      ) {
        return { error: "Forbidden: Cross-tenant check-in denied" as const };
      }

      if (targetMember.status !== "ACTIVE") {
        return { error: `Member account is ${targetMember.status}. Cannot check in.` as const };
      }

      if (
        !targetMember.subscription ||
        targetMember.subscription.status !== "ACTIVE" ||
        new Date(targetMember.subscription.endDate) < now
      ) {
        return {
          error:
            "Member subscription is inactive or expired. Please renew before check-in." as const,
        };
      }

      // Row-level lock on member prevents concurrent duplicate check-in race conditions
      if (ctx.role !== "SUPER_ADMIN") {
        await tx.$executeRaw`SELECT id FROM members WHERE id = ${targetMember.id} AND "tenantId" = ${ctx.tenantId!} FOR UPDATE`;
      } else {
        await tx.$executeRaw`SELECT id FROM members WHERE id = ${targetMember.id} FOR UPDATE`;
      }

      const recentScan = await tx.attendance.findFirst({
        where: {
          memberId: targetMember.id,
          checkIn: { gte: cooldownWindow },
          deletedAt: null,
        },
      });
      if (recentScan) {
        return { attendance: recentScan, targetMember };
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

      const attendance = await tx.attendance.create({
        data: {
          memberId: targetMember.id,
          userId: targetMember.userId,
          branchId: targetMember.user.branchId || ctx.branchId || null,
          tenantId: targetMember.tenantId || targetMember.user.tenantId || ctx.tenantId || null,
          date: today,
          checkIn: now,
          status: "PRESENT",
        },
      });

      return { attendance, targetMember };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/admin/attendance");
    revalidatePath("/admin/attendance/live");
    revalidatePath("/receptionist/check-in");

    const pushTenant = outcome.targetMember.user.tenantId || ctx.tenantId;
    if (pushTenant) {
      await triggerRealtimeEvent(`private-tenant-${pushTenant}`, "attendance:updated", {
        attendanceId: outcome.attendance.id,
        memberId: outcome.targetMember.id,
        memberName: `${outcome.targetMember.user.firstName} ${outcome.targetMember.user.lastName}`,
        action: "CHECK_IN",
        checkIn: outcome.attendance.checkIn.toISOString(),
      });
    }

    return { success: true, data: outcome.attendance };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkOutMember(attendanceId: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.attendance.findUnique({ where: { id: attendanceId } });
      if (!existing) return { error: "Attendance record not found" as const };

      if (ctx.role !== "SUPER_ADMIN" && existing.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      if (existing.checkOut) {
        return { attendance: existing, tenantId: existing.tenantId };
      }

      const updated = await tx.attendance.update({
        where: { id: attendanceId },
        data: { checkOut: new Date() },
      });
      return { attendance: updated, tenantId: existing.tenantId };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/admin/attendance");
    revalidatePath("/admin/attendance/live");

    const pushTenant = outcome.tenantId || ctx.tenantId;
    if (pushTenant) {
      await triggerRealtimeEvent(`private-tenant-${pushTenant}`, "attendance:updated", {
        attendanceId: outcome.attendance.id,
        action: "CHECK_OUT",
        checkOut: outcome.attendance.checkOut?.toISOString(),
      });
    }

    return { success: true, data: outcome.attendance };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Searches for a member by phone, member ID, or userId (for Kiosk & Receptionist mode).
 */
export async function searchMemberByPhone(query: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const trimmed = query?.trim();
    if (!trimmed || trimmed.length < 3) return { success: false, error: "Query too short" };

    const where: any = {
      deletedAt: null,
      OR: [{ user: { phone: { contains: trimmed } } }, { id: trimmed }, { userId: trimmed }],
    };

    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where,
        include: {
          user: { select: { firstName: true, lastName: true, avatar: true, phone: true } },
          subscription: { include: { plan: true } },
        },
      }),
    );

    if (!member) return { success: false, error: "Member not found" };

    return { success: true, data: member };
  } catch {
    return { success: false, error: "Search failed" };
  }
}
