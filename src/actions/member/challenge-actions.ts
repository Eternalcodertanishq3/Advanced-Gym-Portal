"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";

/**
 * Fetches all active community challenges and the member's participation status.
 */
export async function getChallenges() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const challenges = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      return tx.challenge.findMany({
        where: { isActive: true, tenantId: ctx.tenantId! },
        include: {
          participants: {
            where: { memberId: member.id },
          },
          _count: {
            select: { participants: true },
          },
        },
      });
    });

    if (!challenges) return { success: false, error: "Member not found" };

    return { success: true, data: challenges };
  } catch (error) {
    console.error("Error fetching challenges:", error);
    return { success: false, error: "Failed to sync challenge data" };
  }
}

/**
 * Joins an active community challenge scoped to the member's tenant.
 */
export async function joinChallenge(challengeId: string) {
  try {
    if (!challengeId || typeof challengeId !== "string") {
      return { success: false, error: "Invalid challenge" };
    }

    const ctx = await requireActionContext(["MEMBER"]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return { error: "Member not found" as const };

      const challenge = await tx.challenge.findFirst({
        where: {
          id: challengeId,
          tenantId: ctx.tenantId!,
          isActive: true,
          endDate: { gte: new Date() },
        },
        select: { id: true },
      });
      if (!challenge) {
        return { error: "Challenge is inactive, expired, or unavailable." as const };
      }

      await tx.challengeParticipant.create({
        data: {
          challengeId: challenge.id,
          memberId: member.id,
          tenantId: ctx.tenantId!,
          progress: 0,
        },
      });

      return { ok: true as const };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/member/challenges");
    return { success: true };
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { success: false, error: "You have already joined this challenge." };
    }
    console.error("Error joining challenge:", error);
    return { success: false, error: "Failed to join challenge" };
  }
}
