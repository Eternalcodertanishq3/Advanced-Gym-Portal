"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

const STAFF_DOC_ROLES = new Set(["SUPER_ADMIN", "ADMIN", "MANAGER", "RECEPTIONIST"]);

export async function getUserDocuments(memberId: string) {
  try {
    const ctx = await requireActionContext();

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findUnique({
        where: { id: memberId },
        include: { user: { select: { tenantId: true } } },
      });

      if (!member) {
        return { error: "Member not found" as const };
      }

      const isOwner = member.userId === ctx.userId;
      const isStaff = STAFF_DOC_ROLES.has(ctx.role);

      if (!isOwner && !isStaff) {
        return { error: "Forbidden" as const };
      }

      if (
        ctx.role !== "SUPER_ADMIN" &&
        member.tenantId !== ctx.tenantId &&
        member.user.tenantId !== ctx.tenantId
      ) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      const documents = await tx.document.findMany({
        where: { memberId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      return { documents };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };
    return { success: true, data: outcome.documents };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getAllDocuments() {
  try {
    const ctx = await requireActionContext(["SUPER_ADMIN", "ADMIN", "MANAGER", "RECEPTIONIST"]);

    const where: any = { deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const documents = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.document.findMany({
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
      }),
    );
    return { success: true, data: documents };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deleteDocument(id: string) {
  try {
    const ctx = await requireActionContext();

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const doc = await tx.document.findFirst({
        where: { id, deletedAt: null },
        include: { member: { include: { user: { select: { id: true, tenantId: true } } } } },
      });

      if (!doc) {
        return { error: "Document not found" as const };
      }

      const isOwner = doc.member.user.id === ctx.userId;
      const isAdmin = ctx.role === "ADMIN" || ctx.role === "SUPER_ADMIN";

      if (!isOwner && !isAdmin) {
        return { error: "Forbidden" as const };
      }

      if (ctx.role !== "SUPER_ADMIN" && doc.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant access denied" as const };
      }

      await tx.document.update({
        where: { id: doc.id },
        data: { deletedAt: new Date() },
      });

      return { ok: true as const };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    revalidatePath("/admin/documents");
    return { success: true };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
