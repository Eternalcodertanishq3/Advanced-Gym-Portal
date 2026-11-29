"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

/**
 * Fetches all achievements and which ones the member has earned.
 */
export async function getMemberAchievements() {
  try {
    const ctx = await requireActionContext();

    const [allAchievements, userAchievements] = await withTenantRLS(ctx.rlsScope, (tx) =>
      Promise.all([
        tx.achievement.findMany({
          orderBy: { xpValue: "asc" },
        }),
        tx.userAchievement.findMany({
          where: { userId: ctx.userId },
          include: {
            achievement: true,
          },
        }),
      ]),
    );

    const mappedAchievements = allAchievements.map((achievement) => {
      const earned = userAchievements.find((ua) => ua.achievementId === achievement.id);
      return {
        ...achievement,
        unlocked: !!earned,
        unlockedAt: earned?.achievedAt || null,
      };
    });

    return {
      success: true,
      data: {
        achievements: mappedAchievements,
        earnedCount: userAchievements.length,
        totalCount: allAchievements.length,
      },
    };
  } catch (error) {
    console.error("Error fetching achievements:", error);
    return { success: false, error: "Failed to load achievements" };
  }
}

/**
 * Awards XP to a member (restricted to Admin/Super Admin/Trainer only — never self-awarded).
 */
export async function awardXP(userId: string, amount: number, reason: string) {
  if (!Number.isInteger(amount) || amount <= 0 || amount > 10000) {
    return { success: false, error: "XP amount must be an integer between 1 and 10,000" };
  }

  try {
    const ctx = await requireActionContext(["ADMIN", "SUPER_ADMIN", "TRAINER"]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const targetUser = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, tenantId: true },
      });

      if (!targetUser) {
        return { error: "User not found" as const };
      }

      if (ctx.role !== "SUPER_ADMIN" && targetUser.tenantId !== ctx.tenantId) {
        return { error: "Forbidden: Cross-tenant XP award denied" as const };
      }

      const xpTransaction = await tx.xPTransaction.create({
        data: {
          userId,
          tenantId: targetUser.tenantId ?? ctx.tenantId,
          amount,
          reason: reason?.trim() || "Coach Reward",
        },
      });
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { xp: { increment: amount } },
        select: { xp: true },
      });

      return { xpTransaction, updatedUser };
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await triggerRealtimeEvent(`private-user-${userId}`, "notification", {
      id: `xp-${outcome.xpTransaction.id}`,
      title: `+${amount} XP Awarded!`,
      body: outcome.xpTransaction.reason,
      type: "ACHIEVEMENT_UNLOCKED",
      createdAt: outcome.xpTransaction.createdAt.toISOString(),
    });

    return {
      success: true,
      data: { xpTransaction: outcome.xpTransaction, currentXP: outcome.updatedUser.xp },
    };
  } catch (error) {
    console.error("Error awarding XP:", error);
    return { success: false, error: "Failed to award XP" };
  }
}

/**
 * Fetches the leaderboard scoped to the caller's tenant.
 */
export async function getLeaderboard(limit = 10) {
  try {
    const ctx = await requireActionContext();
    const safeLimit = Math.min(Math.max(1, limit), 50);
    const where: any = { role: "MEMBER", status: "ACTIVE", deletedAt: null };
    if (ctx.role !== "SUPER_ADMIN") {
      where.tenantId = ctx.tenantId!;
    }

    const topMembers = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.user.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          avatar: true,
          xp: true,
          member: { select: { joinDate: true } },
        },
        orderBy: { xp: "desc" },
        take: safeLimit,
      }),
    );

    return { success: true, data: topMembers };
  } catch (error) {
    console.error("Error fetching leaderboard:", error);
    return { success: false, error: "Failed to load leaderboard" };
  }
}
