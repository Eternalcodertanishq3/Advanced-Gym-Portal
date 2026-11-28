"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { getBranchContext } from "@/lib/action-utils";
import bcrypt from "bcryptjs";
import { auth } from "@/auth";
import { SECURITY } from "@/lib/constants";
import { serializeData } from "@/lib/utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

export async function getMembers(page = 1, limit = 10, search = "", filterBranchId?: string) {
  try {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (Math.max(1, page) - 1) * safeLimit;

    const { branchId: contextBranchId, role, user } = await getBranchContext();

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

    if (role !== "SUPER_ADMIN" && user.tenantId) {
      where.tenantId = user.tenantId;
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

    const [members, total] = await Promise.all([
      prisma.member.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          user: {
            include: {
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
      prisma.member.count({ where }),
    ]);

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
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "TRAINER" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { id, deletedAt: null };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }

    const member = await prisma.member.findFirst({
      where,
      include: {
        user: {
          include: {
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
            user: true,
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
    });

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
    const { branchId: contextBranchId, user: actor } = await getBranchContext();
    const branchId = formData.branchId || contextBranchId;

    const hashedPassword = await bcrypt.hash(
      SECURITY.DEFAULT_TEMP_PASSWORD(),
      SECURITY.BCRYPT_ROUNDS,
    );

    const tenantId = actor.tenantId || null;

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const existingUser = await tx.user.findFirst({
        where: {
          OR: [{ email: formData.email }, ...(formData.phone ? [{ phone: formData.phone }] : [])],
        },
      });

      if (existingUser) {
        throw new Error("A user with this email or phone already exists.");
      }

      const user = await tx.user.create({
        data: {
          email: formData.email,
          firstName: formData.firstName,
          lastName: formData.lastName,
          phone: formData.phone,
          password: hashedPassword,
          passwordResetRequired: true,
          role: "MEMBER",
          branchId: branchId,
          tenantId,
          status: "ACTIVE",
        },
      });

      const member = await tx.member.create({
        data: {
          userId: user.id,
          tenantId,
          gender: formData.gender,
          dateOfBirth: formData.dateOfBirth ? new Date(formData.dateOfBirth) : null,
          address: formData.address,
          emergencyContact: formData.emergencyContact,
          status: "ACTIVE",
          joinDate: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actor.id,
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
    const tenantId = session.user.tenantId || null;
    const existing = await prisma.member.findFirst({
      where: {
        id,
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
      },
    });
    if (!existing) {
      return { success: false, error: "Member not found" };
    }

    const result = await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      const member = await tx.member.update({
        where: { id: existing.id },
        data: {
          gender: formData.gender,
          dateOfBirth: formData.dateOfBirth ? new Date(formData.dateOfBirth) : null,
          address: formData.address,
          emergencyContact: formData.emergencyContact,
        },
      });

      await tx.user.update({
        where: { id: member.userId },
        data: {
          firstName: formData.firstName,
          lastName: formData.lastName,
          phone: formData.phone,
        },
      });

      return member;
    });

    if (tenantId) {
      await triggerRealtimeEvent(`private-tenant-${tenantId}`, "member:updated", {
        memberId: existing.id,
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
    const tenantId = session.user.tenantId || null;
    const member = await prisma.member.findFirst({
      where: {
        id,
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
      },
      select: { id: true, userId: true, tenantId: true },
    });

    if (!member) {
      return { success: false, error: "Member not found" };
    }

    const effectiveTenant = tenantId || member.tenantId || "SUPER_ADMIN_BYPASS";
    await withTenantRLS(effectiveTenant, async (tx) => {
      await tx.member.update({
        where: { id: member.id },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.user.update({
        where: { id: member.userId },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: session.user.id,
          tenantId: member.tenantId || tenantId,
          action: "DELETE",
          entityType: "MEMBER",
          entityId: member.id,
          newValue: { archived: true },
        },
      });
    });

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
  if (!ids || ids.length === 0) {
    return { success: false, error: "No members specified for bulk archiving." };
  }

  try {
    const tenantId = session.user.tenantId || null;
    const members = await prisma.member.findMany({
      where: {
        id: { in: ids },
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
      },
      select: { id: true, userId: true },
    });

    if (members.length === 0) {
      return { success: false, error: "No matching members found" };
    }

    const memberIds = members.map((m) => m.id);
    const userIds = members.map((m) => m.userId);

    await withTenantRLS(tenantId || "SUPER_ADMIN_BYPASS", async (tx) => {
      await tx.member.updateMany({
        where: { id: { in: memberIds } },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.user.updateMany({
        where: { id: { in: userIds } },
        data: {
          status: "INACTIVE",
          deletedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: session.user.id,
          tenantId,
          action: "DELETE",
          entityType: "MEMBER",
          entityId: memberIds.join(",").slice(0, 255),
          newValue: { count: memberIds.length, bulk: true, archived: true },
        },
      });
    });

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
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "MANAGER" &&
      session.user.role !== "SUPER_ADMIN" &&
      session.user.role !== "RECEPTIONIST")
  ) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const tenantId = session.user.tenantId || null;
    const existing = await prisma.member.findFirst({
      where: {
        id: memberId,
        deletedAt: null,
        ...(session.user.role !== "SUPER_ADMIN" && tenantId ? { tenantId } : {}),
      },
    });
    if (!existing) {
      return { success: false, error: "Member not found" };
    }

    const effectiveTrainerId = trainerId && trainerId !== "none" ? trainerId : null;

    const updatedMember = await prisma.member.update({
      where: { id: existing.id },
      data: {
        trainerId: effectiveTrainerId,
      },
      include: {
        user: true,
        trainer: {
          include: {
            user: true,
          },
        },
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: session.user.id,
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

    if (existing.tenantId || tenantId) {
      await triggerRealtimeEvent(
        `private-tenant-${existing.tenantId || tenantId}`,
        "member:updated",
        {
          memberId: existing.id,
          action: "ASSIGN_TRAINER",
        },
      );
    }

    revalidatePath(`/admin/members/${memberId}`);
    revalidatePath("/admin/members");

    return { success: true, data: serializeData(updatedMember) };
  } catch (error: unknown) {
    console.error("Error assigning trainer:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to assign trainer",
    };
  }
}

export async function getTrainersList() {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const { branchId, role, user } = await getBranchContext();
    const where: any = {
      isActive: true,
      user: {
        deletedAt: null,
        status: "ACTIVE",
      },
    };
    if (role !== "SUPER_ADMIN" && user.tenantId) {
      where.user.tenantId = user.tenantId;
    }
    if (role !== "SUPER_ADMIN" && branchId) {
      where.user.branchId = branchId;
    }

    const trainers = await prisma.trainer.findMany({
      where,
      include: {
        user: true,
        _count: {
          select: {
            members: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    return { success: true, data: serializeData(trainers) };
  } catch (error: unknown) {
    console.error("Error fetching trainers list:", error);
    return {
      success: false,
      error: (error instanceof Error ? error.message : String(error)) || "Failed to fetch trainers",
    };
  }
}
