"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { serializeData } from "@/lib/utils";

export async function getMemberProfile() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        include: {
          user: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
              avatar: true,
              branch: {
                select: {
                  name: true,
                },
              },
            },
          },
          subscription: {
            include: {
              plan: true,
            },
          },
          _count: {
            select: {
              attendance: {
                where: {
                  date: {
                    gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
                  },
                },
              },
            },
          },
        },
      }),
    );

    if (!member) {
      return { success: false, error: "Member profile not found" };
    }

    return { success: true, data: serializeData(member) };
  } catch (error) {
    console.error("Error fetching member profile:", error);
    return { success: false, error: "Failed to fetch profile" };
  }
}
