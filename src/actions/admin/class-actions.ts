"use server";

import { revalidatePath } from "next/cache";
import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getClasses(page = 1, limit = 10, search = "") {
  try {
    const ctx = await requireActionContext();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const whereClause: any = {};
    if (ctx.role !== "SUPER_ADMIN") {
      whereClause.tenantId = ctx.tenantId!;
    }
    if (search) {
      whereClause.name = { contains: search, mode: "insensitive" };
    }

    const [classes, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.gymClass.findMany({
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
        tx.gymClass.count({ where: whereClause }),
      ]),
    );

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
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const capacity = Number(data.capacity);
    const duration = Number(data.duration);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) {
      return { success: false, error: "Capacity must be an integer between 1 and 500" };
    }
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      return { success: false, error: "Duration must be an integer between 5 and 480 minutes" };
    }

    const tenantId = ctx.tenantId;
    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const trainer = await tx.trainer.findFirst({
        where: {
          id: data.trainerId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        select: { id: true },
      });
      if (!trainer) {
        return { error: "Selected trainer was not found in your gym" as const };
      }

      const gymClass = await tx.gymClass.create({
        data: {
          name: data.name,
          description: data.description,
          trainerId: trainer.id,
          category: data.category,
          maxCapacity: capacity,
          duration,
          tenantId,
          branchId: ctx.branchId || null,
        },
      });
      return { gymClass };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/admin/classes");
    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "class:updated", {
        classId: outcome.gymClass.id,
        action: "CREATE",
      });
    }
    return { success: true, data: outcome.gymClass };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getClassById(id: string) {
  try {
    const ctx = await requireActionContext();
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const cls = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.gymClass.findFirst({
        where,
        include: {
          trainer: {
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  avatar: true,
                },
              },
            },
          },
          schedules: true,
        },
      }),
    );
    if (!cls) return { success: false, error: "Class not found" };
    return { success: true, data: cls };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function updateClass(id: string, data: any) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const capacity = Number(data.capacity);
    const duration = Number(data.duration);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) {
      return { success: false, error: "Capacity must be an integer between 1 and 500" };
    }
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
      return { success: false, error: "Duration must be an integer between 5 and 480 minutes" };
    }

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.gymClass.findFirst({ where });
      if (!existing) return { error: "Class not found" as const };

      if (data.trainerId) {
        const trainer = await tx.trainer.findFirst({
          where: {
            id: data.trainerId,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
          },
          select: { id: true },
        });
        if (!trainer) return { error: "Selected trainer not found in this gym" as const };
      }

      const cls = await tx.gymClass.update({
        where: { id: existing.id },
        data: {
          name: data.name,
          description: data.description,
          trainerId: data.trainerId,
          category: data.category,
          maxCapacity: capacity,
          duration,
          isActive: data.isActive,
        },
      });
      return { existing, cls };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    revalidatePath("/admin/classes");
    if (outcome.existing.tenantId) {
      await triggerRealtimeEvent(`private-tenant-${outcome.existing.tenantId}`, "class:updated", {
        classId: outcome.cls.id,
        action: "UPDATE",
      });
    }
    return { success: true, data: outcome.cls };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteClass(id: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN"]);
    const where: any = { id };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const existing = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const found = await tx.gymClass.findFirst({ where });
      if (!found) return null;
      await tx.gymClass.delete({ where: { id: found.id } });
      return found;
    });
    if (!existing) return { success: false, error: "Class not found" };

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
    const ctx = await requireActionContext();
    const now = new Date();

    // Atomic Transaction with row-level lock on class_schedules to prevent overbooking
    const { booking, classTenantId, className } = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: {
          userId: ctx.userId,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: ctx.tenantId! } : {}),
        },
        include: {
          user: { select: { tenantId: true } },
          subscription: { select: { status: true, endDate: true } },
        },
      });

      if (!member) {
        throw new Error("Member profile not found");
      }

      if (member.status !== "ACTIVE") {
        throw new Error("Your membership is not active.");
      }

      if (
        !member.subscription ||
        member.subscription.status !== "ACTIVE" ||
        new Date(member.subscription.endDate) < now
      ) {
        throw new Error("An active subscription is required to book classes.");
      }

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

      if (ctx.role !== "SUPER_ADMIN" && schedule.class.tenantId !== ctx.tenantId) {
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
              tenantId: schedule.class.tenantId ?? ctx.tenantId,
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
    await triggerRealtimeEvent(`private-user-${ctx.userId}`, "notification", {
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
