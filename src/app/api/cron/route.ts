import { NextResponse } from "next/server";
import { withTenantRLS } from "@/lib/rls";
import { DunningService } from "@/lib/dunning-service";
import crypto from "crypto";

function safeBearerMatch(authHeader: string | null, secret: string): boolean {
  if (!authHeader) return false;
  const expected = `Bearer ${secret}`;
  const bufA = Buffer.from(authHeader, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(req: Request) {
  try {
    const authHeader = req.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || !safeBearerMatch(authHeader, cronSecret)) {
      console.warn("CRON_SECRET missing or invalid authorization header.");
      return NextResponse.json({ error: "Unauthorized access" }, { status: 401 });
    }

    const now = new Date();
    const startTime = Date.now();
    const BATCH_SIZE = 250;
    const MAX_BATCHES = 20;

    let totalExpiredSubscriptions = 0;
    let totalExpiredMembers = 0;
    let totalExpiredTenants = 0;

    await withTenantRLS("SUPER_ADMIN_BYPASS", async (tx) => {
      let hasMore = true;
      let batches = 0;
      let cursorId: string | undefined;

      // 1. Process Expired Subscriptions & Members in bounded cursor chunks
      while (hasMore && batches < MAX_BATCHES) {
        batches++;
        const expiredBatch = await tx.subscription.findMany({
          where: {
            status: "ACTIVE",
            endDate: { lt: now },
          },
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          orderBy: { id: "asc" },
          take: BATCH_SIZE,
          select: {
            id: true,
            memberId: true,
          },
        });

        if (expiredBatch.length === 0) {
          hasMore = false;
          break;
        }

        cursorId = expiredBatch[expiredBatch.length - 1].id;
        const subIds = expiredBatch.map((s: any) => s.id);
        const memberIds = expiredBatch.map((s: any) => s.memberId).filter(Boolean);

        await tx.subscription.updateMany({
          where: { id: { in: subIds } },
          data: { status: "EXPIRED" },
        });
        await tx.member.updateMany({
          where: { id: { in: memberIds }, status: "ACTIVE" },
          data: { status: "EXPIRED" },
        });

        totalExpiredSubscriptions += subIds.length;
        totalExpiredMembers += memberIds.length;

        if (expiredBatch.length < BATCH_SIZE) {
          hasMore = false;
        }
      }

      // 2. Expire Overdue B2B Tenants
      const expiredTenants = await tx.tenant.updateMany({
        where: {
          saasStatus: "ACTIVE",
          saasExpiry: { lt: now },
        },
        data: {
          saasStatus: "EXPIRED",
        },
      });
      totalExpiredTenants = expiredTenants.count;
    });

    // 3. Process overdue dunning suspensions
    const dunningResult = await DunningService.processOverdueSuspensions();

    const executionDurationMs = Date.now() - startTime;

    const result = {
      expiredSubscriptionsCount: totalExpiredSubscriptions,
      expiredMembersCount: totalExpiredMembers,
      expiredTenantsCount: totalExpiredTenants,
      suspendedDunningCount: dunningResult.suspendedCount,
      executionDurationMs,
    };

    console.debug(
      `[Subscription Cron Executed]: Expired ${result.expiredSubscriptionsCount} subscriptions, ${result.expiredTenantsCount} tenants, suspended ${result.suspendedDunningCount} overdue dunning accounts in ${executionDurationMs}ms.`,
    );

    return NextResponse.json({
      success: true,
      message: "Subscription status verification completed successfully.",
      data: result,
    });
  } catch (error: unknown) {
    console.error("Scheduled cron verification job failed:", error);
    return NextResponse.json({ error: "Internal Cron Error" }, { status: 500 });
  }
}
