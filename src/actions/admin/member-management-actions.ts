"use server";

import { revalidatePath } from "next/cache";
import { getBranchContext, requireActionContext } from "@/lib/action-utils";
import bcrypt from "bcryptjs";
import { SECURITY } from "@/lib/constants";
import { serializeData } from "@/lib/utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";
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

const CreateMemberSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  firstName: z.string().trim().min(1, "First name is required").max(60),
  lastName: z.string().trim().min(1, "Last name is required").max(60),
  phone: z.string().trim().max(25).optional().nullable(),
  branchId: z.string().trim().optional().nullable(),
  gender: z.string().trim().max(30).optional().nullable(),
  dateOfBirth: z.string().trim().optional().nullable(),
  address: z.string().trim().max(250).optional().nullable(),
  emergencyContact: z.string().trim().max(120).optional().nullable(),
});

const UpdateMemberSchema = z.object({
  firstName: z.string().trim().min(1).max(60).optional(),
  lastName: z.string().trim().min(1).max(60).optional(),
  phone: z.string().trim().max(25).optional().nullable(),
  gender: z.string().trim().max(30).optional().nullable(),
  dateOfBirth: z.string().trim().optional().nullable(),
  address: z.string().trim().max(250).optional().nullable(),
  emergencyContact: z.string().trim().max(120).optional().nullable(),
});

export async function getMembers(page = 1, limit = 10, search = "", filterBranchId?: string) {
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
    const { branchId: contextBranchId, role } = await getBranchContext();

    const effectiveBranchId =
      role === "SUPER_ADMIN" && filterBranchId && filterBranchId !== "ALL"
        ? filterBranchId
        : contextBranchId;

    const where: any = {
      deletedAt: null,
      user: {
        deletedAt: null,
      },
    };

    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    if (effectiveBranchId) {
      where.user = {
        ...where.user,
        branchId: effectiveBranchId,
      };
    }

    if (search) {
      const searchTerms = search.trim().split(/\s+/);

      where.user = {
        ...where.user,
        AND: searchTerms.map((term) => ({
          OR: [
            { firstName: { contains: term, mode: "insensitive" as const } },
            { lastName: { contains: term, mode: "insensitive" as const } },
            { email: { contains: term, mode: "insensitive" as const } },
            { phone: { contains: term, mode: "insensitive" as const } },
          ],
        })),
      };
    }

    const [members, total] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.member.findMany({
          where,
          skip,
          take: safeLimit,
          include: {
            user: {
              select: {
                ...SAFE_USER_SELECT,
                branch: true,
              },
            },
            subscription: {
              include: {
                plan: true,
              },
            },
          },
          orderBy: { joinDate: "desc" },
        }),
        tx.member.count({ where }),
      ]),
    );

    return {
      success: true,
      data: serializeData(members),
      meta: {
        total,
        page,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  } catch (error: unknown) {
    console.error("Error fetching members:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch members",
    };
  }
}

export async function getMemberById(id: string) {
  try {
    const ctx = await requireActionContext([
      "ADMIN",
      "MANAGER",
      "RECEPTIONIST",
      "TRAINER",
      "SUPER_ADMIN",
    ]);

    const where: any = { id, deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where,
        include: {
          user: {
            select: {
              ...SAFE_USER_SELECT,
              branch: true,
            },
          },
          subscription: {
            include: {
              plan: true,
            },
          },
          trainer: {
            include: {
              user: {
                select: SAFE_USER_SELECT,
              },
            },
          },
          attendance: {
            take: 5,
            orderBy: { date: "desc" },
          },
          payments: {
            take: 5,
            orderBy: { createdAt: "desc" },
          },
        },
      }),
    );

    if (!member) {
      return { success: false, error: "Member not found" };
    }

    return { success: true, data: serializeData(member) };
  } catch (error: unknown) {
    console.error("Error fetching member:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) ||
        "Failed to fetch member details",
    };
  }
}

export async function createMember(formData: any) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const parsed = CreateMemberSchema.safeParse(formData);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;

    const { branchId: contextBranchId } = await getBranchContext();
    const branchId = input.branchId || contextBranchId || null;

    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );

    const tenantId = ctx.tenantId;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      if (branchId) {
        const branch = await tx.branch.findUnique({
          where: { id: branchId },
          select: { id: true, tenantId: true },
        });
        if (!branch || (ctx.role !== "SUPER_ADMIN" && branch.tenantId !== tenantId)) {
          throw new Error("Invalid branch selected for this gym.");
        }
      }

      const existingUser = await tx.user.findFirst({
        where: {
          OR: [{ email: input.email }, ...(input.phone ? [{ phone: input.phone }] : [])],
        },
        select: { id: true },
      });

      if (existingUser) {
        throw new Error("A user with this email or phone already exists.");
      }

      const user = await tx.user.create({
        data: {
          email: input.email,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone ?? undefined,
          password: hashedPassword,
          passwordResetRequired: true,
          role: "MEMBER",
          branchId: branchId,
          tenantId,
          status: "ACTIVE",
        },
        select: SAFE_USER_SELECT,
      });

      const member = await tx.member.create({
        data: {
          userId: user.id,
          tenantId,
          gender: (input.gender as any) ?? undefined,
          dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null,
          address: input.address ?? undefined,
          emergencyContact: input.emergencyContact ?? undefined,
          status: "ACTIVE",
          joinDate: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId,
          action: "CREATE",
          entityType: "MEMBER",
          entityId: member.id,
          newValue: { email: user.email, name: `${user.firstName} ${user.lastName}` },
        },
      });

      return { user, member };
    });

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "member:updated", {
        memberId: result.member.id,
        action: "CREATE",
      });
    }

    revalidatePath("/admin/members");
    revalidatePath("/super-admin/audit-logs");
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error creating member:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to create member",
    };
  }
}

export async function updateMember(id: string, formData: any) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const parsed = UpdateMemberSchema.safeParse(formData);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    const input = parsed.data;
    const tenantId = ctx.tenantId;

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.member.findFirst({
        where: {
          id,
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
      });
      if (!existing) {
        return null;
      }

      const member = await tx.member.update({
        where: { id: existing.id },
        data: {
          ...(input.gender !== undefined ? { gender: input.gender as any } : {}),
          ...(input.dateOfBirth !== undefined
            ? { dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null }
            : {}),
          ...(input.address !== undefined ? { address: input.address } : {}),
          ...(input.emergencyContact !== undefined
            ? { emergencyContact: input.emergencyContact }
            : {}),
        },
      });

      await tx.user.update({
        where: { id: member.userId },
        data: {
          ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
          ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
        },
      });

      return member;
    });

    if (!result) {
      return { success: false, error: "Member not found" };
    }

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "member:updated", {
        memberId: result.id,
        action: "UPDATE",
      });
    }

    revalidatePath("/admin/members");
    revalidatePath(`/admin/members/${id}`);
    return { success: true, data: serializeData(result) };
  } catch (error: unknown) {
    console.error("Error updating member:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to update member",
    };
  }
}

export async function archiveMember(id: string) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId;

    const member = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const found = await tx.member.findFirst({
        where: {
          id,
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        select: { id: true, userId: true, tenantId: true },
      });
      if (!found) return null;

      await tx.member.update({
        where: { id: found.id },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.user.update({
        where: { id: found.userId },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId: found.tenantId || tenantId,
          action: "DELETE",
          entityType: "MEMBER",
          entityId: found.id,
          newValue: { archived: true },
        },
      });

      return found;
    });

    if (!member) {
      return { success: false, error: "Member not found" };
    }

    if (member.tenantId || tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${member.tenantId || tenantId}`,
        "member:updated",
        {
          memberId: member.id,
          action: "ARCHIVE",
        },
      );
    }

    revalidatePath("/admin/members");
    return { success: true, message: "Member successfully archived." };
  } catch (error: unknown) {
    console.error("Error archiving member:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to archive member",
    };
  }
}

export async function bulkArchiveMembers(ids: string[]) {
  if (!ids || ids.length === 0) {
    return { success: false, error: "No members specified for bulk archiving." };
  }

  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "RECEPTIONIST", "SUPER_ADMIN"]);
    const tenantId = ctx.tenantId;

    const memberIds = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const members = await tx.member.findMany({
        where: {
          id: { in: ids },
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        select: { id: true, userId: true },
      });

      if (members.length === 0) return [];

      const mIds = members.map((m) => m.id);
      const uIds = members.map((m) => m.userId);

      await tx.member.updateMany({
        where: { id: { in: mIds } },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.user.updateMany({
        where: { id: { in: uIds } },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId,
          action: "DELETE",
          entityType: "MEMBER",
          entityId: mIds.join(",").slice(0, 255),
          newValue: { count: mIds.length, bulk: true, archived: true },
        },
      });

      return mIds;
    });

    if (memberIds.length === 0) {
      return { success: false, error: "No matching members found" };
    }

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "member:updated", {
        memberIds,
        action: "BULK_ARCHIVE",
      });
    }

    revalidatePath("/admin/members");
    return { success: true, message: `Successfully archived ${memberIds.length} members.` };
  } catch (error: unknown) {
    console.error("Error bulk archiving members:", error);
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) ||
        "Failed to bulk archive members",
    };
  }
}

export async function assignTrainerToMember(memberId: string, trainerId: string | null) {
  try {
    const ctx = await requireActionContext(["ADMIN", "MANAGER", "SUPER_ADMIN", "RECEPTIONIST"]);
    const tenantId = ctx.tenantId;
    const effectiveTrainerId = trainerId && trainerId !== "none" ? trainerId : null;

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const existing = await tx.member.findFirst({
        where: {
          id: memberId,
          deletedAt: null,
          ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
        },
        select: { id: true, tenantId: true },
      });
      if (!existing) {
        return { error: "Member not found" as const };
      }

      if (effectiveTrainerId) {
        const trainer = await tx.trainer.findFirst({
          where: {
            id: effectiveTrainerId,
            isActive: true,
            ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
            user: {
              deletedAt: null,
              status: "ACTIVE",
              ...(ctx.role !== "SUPER_ADMIN" ? { tenantId: tenantId! } : {}),
            },
          },
          select: { id: true },
        });
        if (!trainer) {
          return { error: "Selected trainer not found in this gym" as const };
        }
      }

      const updatedMember = await tx.member.update({
        where: { id: existing.id },
        data: {
          trainerId: effectiveTrainerId,
        },
        include: {
          user: { select: SAFE_USER_SELECT },
          trainer: {
            include: {
              user: { select: SAFE_USER_SELECT },
            },
          },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: ctx.userId,
          tenantId: existing.tenantId || tenantId,
          action: "UPDATE",
          entityType: "MEMBER",
          entityId: existing.id,
          newValue: {
            trainerId: effectiveTrainerId,
            trainerName: updatedMember.trainer
              ? `${updatedMember.trainer.user.firstName} ${updatedMember.trainer.user.lastName}`
              : null,
          },
        },
      });

      return { existing, updatedMember };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    if (outcome.existing.tenantId || tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${outcome.existing.tenantId || tenantId}`,
        "member:updated",
        {
          memberId: outcome.existing.id,
          action: "ASSIGN_TRAINER",
        },
      );
    }

    revalidatePath(`/admin/members/${memberId}`);
    revalidatePath("/admin/members");

    return { success: true, data: serializeData(outcome.updatedMember) };
  } catch (error: unknown) {
    console.error("Error assigning trainer:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to assign trainer",
    };
  }
}

export async function getTrainersList() {
  try {
    const ctx = await requireActionContext();
    const { branchId, role } = await getBranchContext();

    const where: any = {
      isActive: true,
      user: {
        deletedAt: null,
        status: "ACTIVE",
      },
    };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
      where.user.tenantId = ctx.tenantId!;
    }
    if (role !== "SUPER_ADMIN" && branchId) {
      where.user.branchId = branchId;
    }

    const trainers = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.trainer.findMany({
        where,
        include: {
          user: { select: SAFE_USER_SELECT },
          _count: {
            select: {
              members: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );

    return { success: true, data: serializeData(trainers) };
  } catch (error: unknown) {
    console.error("Error fetching trainers list:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch trainers",
    };
  }
}
