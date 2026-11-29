"use server";

import { requireActionContext } from "@/lib/action-utils";

export async function getUserChats(userId: string) {
  try {
    const ctx = await requireActionContext();
    if (ctx.userId !== userId && ctx.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized" };
    }
    return { success: true, data: [] };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
