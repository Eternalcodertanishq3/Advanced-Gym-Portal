"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getClasses(page = 1, limit = 10, search = "") {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Unauthorized" };
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      whereClause.tenantId = session.user.tenantId;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [classes, total] = await Promise.all([
      prisma.gymClass.findMany({
        where: whereClause,
        include: {
          trainer: {
            include: { user: { select: { firstName: true, lastName: true } } },
          },
          schedules: {
            include: {
              _count: {
                select: { bookings: { where: { status: "CONFIRMED" } } },
              },
            },
          },
        },
        orderBy: { name: "asc" },
        skip,
        take: safeLimit,
      }),
      prisma.gymClass.count({ where: whereClause }),
    ]);

    return {
      success: true,
      data: {
        classes,
        pagination: { total, pages: Math.ceil(total / safeLimit), page, limit: safeLimit },
      },
    };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function createClass(data: {
  name: string;
  description?: string;
  trainerId: string;
  category: any;
  capacity: number;
  duration: number;
}) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || null;
    const gymClass = await prisma.gymClass.create({
      data: {
        name: data.name,
        description: data.description,
        trainerId: data.trainerId,
        category: data.category,
        maxCapacity: Number(data.capacity),
        duration: Number(data.duration),
        tenantId,
        branchId: session.user.branchId || null,
      },
    });

    revalidatePath("/admin/classes");
    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "class:updated", {
        classId: gymClass.id,
        action: "CREATE",
      });
    }
    return { success: true, data: gymClass };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getClassById(id: string) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Unauthorized" };
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }

    const cls = await prisma.gymClass.findFirst({
      where,
      include: {
        trainer: { include: { user: true } },
        schedules: true,
      },
    });
    if (!cls) return { success: false, error: "Class not found" };
    return { success: true, data: cls };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function updateClass(id: string, data: any) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const existing = await prisma.gymClass.findFirst({ where });
    if (!existing) return { success: false, error: "Class not found" };

    const cls = await prisma.gymClass.update({
      where: { id: existing.id },
      data: {
        name: data.name,
        description: data.description,
        trainerId: data.trainerId,
        category: data.category,
        maxCapacity: Number(data.capacity),
        duration: Number(data.duration),
        isActive: data.isActive,
      },
    });

    revalidatePath("/admin/classes");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "class:updated", {
        classId: cls.id,
        action: "UPDATE",
      });
    }
    return { success: true, data: cls };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteClass(id: string) {
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }
    const existing = await prisma.gymClass.findFirst({ where });
    if (!existing) return { success: false, error: "Class not found" };

    await prisma.gymClass.delete({
      where: { id: existing.id },
    });

    revalidatePath("/admin/classes");
    if (existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${existing.tenantId}`, "class:updated", {
        classId: existing.id,
        action: "DELETE",
      });
    }
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function bookClass(scheduleId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
      include: { user: { select: { tenantId: true } } },
    });

    if (!member) return { success: false, error: "Member profile not found" };

    const tenantId = session.user.tenantId || member.user.tenantId || "SUPER_ADMIN_BYPASS";
    const { withTenantRLS } = await import("@/lib/rls");

    // Atomic Transaction with row-level lock on class_schedules to prevent overbooking
    const { booking, classTenantId, className } = await withTenantRLS(tenantId, async (tx) => {
      const locked = (await tx.$queryRaw`
        SELECT id FROM class_schedules WHERE id = ${scheduleId} FOR UPDATE
      `) as Array<{ id: string }>;

      if (!locked || locked.length === 0) {
        throw new Error("Class schedule not found");
      }

      const schedule = await tx.classSchedule.findUnique({
        where: { id: scheduleId },
        include: {
          class: true,
          _count: { select: { bookings: { where: { status: "CONFIRMED" } } } },
        },
      });

      if (!schedule || !schedule.class.isActive) {
        throw new Error("Class schedule not found or inactive");
      }

      if (
        session.user.role !== "SUPER_ADMIN" &&
        session.user.tenantId &&
        schedule.class.tenantId &&
        schedule.class.tenantId !== session.user.tenantId
      ) {
        throw new Error("Forbidden: Cross-tenant class booking denied");
      }

      const existing = await tx.classBooking.findUnique({
        where: { scheduleId_memberId: { scheduleId, memberId: member.id } },
      });

      if (existing && existing.status === "CONFIRMED") {
        throw new Error("You have already booked this class session.");
      }

      if (schedule._count.bookings >= schedule.class.maxCapacity) {
        throw new Error("This class is fully booked.");
      }

      const savedBooking = existing
        ? await tx.classBooking.update({
            where: { id: existing.id },
            data: {
              status: "CONFIRMED",
              bookedAt: new Date(),
              cancelledAt: null,
              cancelReason: null,
            },
          })
        : await tx.classBooking.create({
            data: {
              scheduleId,
              memberId: member.id,
              status: "CONFIRMED",
            },
          });

      return {
        booking: savedBooking,
        classTenantId: schedule.class.tenantId,
        className: schedule.class.name,
      };
    });

    revalidatePath("/member/classes");
    revalidatePath("/admin/classes");

    if (classTenantId) {
      await triggerRealtimeEvent(`private-tenant-${classTenantId}`, "class:updated", {
        scheduleId,
        bookingId: booking.id,
      });
    }
    await triggerRealtimeEvent(`private-user-${session.user.id}`, "notification", {
      id: `booking-${booking.id}`,
      title: "Class Spot Confirmed",
      body: `You are booked for ${className}.`,
      type: "CLASS_REMINDER",
      createdAt: new Date().toISOString(),
    });

    return { success: true, data: booking };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Failed to book class";
    return { success: false, error: message };
  }
}
