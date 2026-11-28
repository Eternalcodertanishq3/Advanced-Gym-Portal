"use server";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

const STAFF_DOC_ROLES = new Set(["SUPER_ADMIN", "ADMIN", "MANAGER", "RECEPTIONIST"]);

export async function getUserDocuments(memberId: string) {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: { user: { select: { tenantId: true } } },
    });

    if (!member) {
      return { success: false, error: "Member not found" };
    }

    const isOwner = member.userId === session.user.id;
    const isStaff = STAFF_DOC_ROLES.has(session.user.role);

    if (!isOwner && !isStaff) {
      return { success: false, error: "Forbidden" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      member.user.tenantId &&
      member.user.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    const documents = await prisma.document.findMany({
      where: { memberId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return { success: true, data: documents };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getAllDocuments() {
  const session = await auth();
  if (!session?.user?.id || !STAFF_DOC_ROLES.has(session.user.role)) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const where: any = { deletedAt: null };
    if (session.user.role !== "SUPER_ADMIN") {
      if (!session.user.tenantId) {
        return { success: false, error: "Tenant context required" };
      }
      where.tenantId = session.user.tenantId;
    }

    const documents = await prisma.document.findMany({
      where,
      include: {
        member: {
          include: {
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return { success: true, data: documents };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteDocument(id: string) {
  const session = await auth();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  try {
    const doc = await prisma.document.findFirst({
      where: { id, deletedAt: null },
      include: { member: { include: { user: { select: { id: true, tenantId: true } } } } },
    });

    if (!doc) {
      return { success: false, error: "Document not found" };
    }

    const isOwner = doc.member.user.id === session.user.id;
    const isAdmin = session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN";

    if (!isOwner && !isAdmin) {
      return { success: false, error: "Forbidden" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      doc.tenantId &&
      doc.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant access denied" };
    }

    await prisma.document.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });

    revalidatePath("/admin/documents");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
