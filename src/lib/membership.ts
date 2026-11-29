import prisma from "@/lib/prisma";
import { verifyActiveSession } from "@/lib/action-utils";

/**
 * 🦅 EAGLE GYM — Feature Access Check
 * Checks if the current authenticated member has access to a specific feature.
 */
export async function getMemberFeatures() {
  let liveUser;
  try {
    liveUser = await verifyActiveSession();
  } catch {
    return [];
  }
  if (liveUser.role !== "MEMBER" || !liveUser.tenantId) return [];

  const member = await prisma.member.findFirst({
    where: {
      userId: liveUser.id,
      tenantId: liveUser.tenantId,
      status: "ACTIVE",
    },
    include: {
      subscription: {
        include: { plan: true },
      },
    },
  });

  if (!member?.subscription || member.subscription.status !== "ACTIVE") {
    return [];
  }

  // Ensure the subscription hasn't expired
  if (new Date() > new Date(member.subscription.endDate)) {
    return [];
  }

  return member.subscription.plan.features || [];
}

/**
 * Check if a user has a specific feature
 */
export async function hasFeature(featureId: string) {
  const features = await getMemberFeatures();
  return features.includes(featureId);
}

/**
 * Check if a member has any active subscription
 */
export async function hasActiveSubscription(userId: string) {
  const subscription = await prisma.subscription.findFirst({
    where: {
      member: { userId, status: "ACTIVE" },
      status: "ACTIVE",
      endDate: { gte: new Date() },
    },
  });
  return !!subscription;
}
