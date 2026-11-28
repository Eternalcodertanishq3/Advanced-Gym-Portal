"use server";

import prisma from "@/lib/prisma";
import { auth } from "@/auth";
import { triggerRealtimeEvent } from "@/lib/pusher-server";

/**
 * Fetches all achievements and which ones the member has earned.
 */
export async function getMemberAchievements() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { success: false, error: "Unauthorized" };
    }

    const [allAchievements, userAchievements] = await Promise.all([
      prisma.achievement.findMany({
        orderBy: { xpValue: "asc" },
      }),
      prisma.userAchievement.findMany({
        where: { userId: session.user.id },
        include: {
          achievement: true,
        },
      }),
    ]);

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
  const session = await auth();
  if (
    !session?.user?.id ||
    (session.user.role !== "ADMIN" &&
      session.user.role !== "SUPER_ADMIN" &&
      session.user.role !== "TRAINER")
  ) {
    return { success: false, error: "Unauthorized" };
  }

  if (!Number.isInteger(amount) || amount <= 0 || amount > 10000) {
    return { success: false, error: "XP amount must be an integer between 1 and 10,000" };
  }

  try {
    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, tenantId: true },
    });

    if (!targetUser) {
      return { success: false, error: "User not found" };
    }

    if (
      session.user.role !== "SUPER_ADMIN" &&
      session.user.tenantId &&
      targetUser.tenantId &&
      targetUser.tenantId !== session.user.tenantId
    ) {
      return { success: false, error: "Forbidden: Cross-tenant XP award denied" };
    }

    const [xpTransaction, updatedUser] = await prisma.$transaction([
      prisma.xPTransaction.create({
        data: { userId, amount, reason: reason?.trim() || "Coach Reward" },
      }),
      prisma.user.update({
        where: { id: userId },
        data: { xp: { increment: amount } },
      }),
    ]);

    await triggerRealtimeEvent(`private-user-${userId}`, "notification", {
      id: `xp-${xpTransaction.id}`,
      title: `+${amount} XP Awarded!`,
      body: xpTransaction.reason,
      type: "ACHIEVEMENT_UNLOCKED",
      createdAt: xpTransaction.createdAt.toISOString(),
    });

    return { success: true, data: { xpTransaction, currentXP: updatedUser.xp } };
  } catch (error) {
    console.error("Error awarding XP:", error);
    return { success: false, error: "Failed to award XP" };
  }
}

/**
 * Fetches the leaderboard scoped to the caller's tenant.
 */
export async function getLeaderboard(limit = 10) {
  const session = await auth();
  if (!session?.user?.id) return { success: false, error: "Unauthorized" };
  try {
    const safeLimit = Math.min(Math.max(1, limit), 50);
    const where: any = { role: "MEMBER", status: "ACTIVE", deletedAt: null };
    if (session.user.role !== "SUPER_ADMIN" && session.user.tenantId) {
      where.tenantId = session.user.tenantId;
    }

    const topMembers = await prisma.user.findMany({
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
    });

    return { success: true, data: topMembers };
  } catch (error) {
    console.error("Error fetching leaderboard:", error);
    return { success: false, error: "Failed to load leaderboard" };
  }
}
