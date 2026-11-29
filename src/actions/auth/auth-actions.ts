"use server";

import { verifyActiveSession } from "@/lib/action-utils";
import { NameSchema, PhoneSchema } from "@/lib/validators";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const UpdateAuthProfileSchema = z.object({
  firstName: NameSchema.optional(),
  lastName: NameSchema.optional(),
  phone: PhoneSchema.optional(),
});

export async function getUserProfile(userId: string) {
  try {
    const actor = await verifyActiveSession();
    if (actor.id !== userId && actor.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized" };
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        avatar: true,
        role: true,
        status: true,
        tenantId: true,
        branchId: true,
        member: true,
        trainer: true,
        receptionist: true,
        worker: true,
      },
    });
    return { success: true, data: user };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : "Unauthorized" };
  }
}

export async function updateUserProfile(
  userId: string,
  rawData: { firstName?: string; lastName?: string; phone?: string },
) {
  try {
    const actor = await verifyActiveSession();
    if (actor.id !== userId && actor.role !== "SUPER_ADMIN") {
      return { success: false, error: "Unauthorized" };
    }

    const data = UpdateAuthProfileSchema.parse(rawData);

    const user = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.firstName !== undefined ? { firstName: data.firstName } : {}),
        ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
        ...(data.phone !== undefined ? { phone: data.phone } : {}),
      },
      select: {
        id: true,
        email: true,
        phone: true,
        firstName: true,
        lastName: true,
        avatar: true,
        role: true,
      },
    });
    revalidatePath("/");
    return { success: true, data: user };
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      return { success: false, error: error.issues[0].message };
    }
    return { success: false, error: "Failed to update profile" };
  }
}
