"use server";

import { requireActionContext, verifyActiveSession } from "@/lib/action-utils";
import prisma from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { PasswordSchema } from "@/lib/validators";
import bcrypt from "bcryptjs";

/**
 * Updates the user's password.
 */
export async function updatePassword(data: { current: string; new: string }) {
  try {
    const liveUser = await verifyActiveSession();

    const parsedNew = PasswordSchema.safeParse(data?.new);
    if (!parsedNew.success) {
      return { success: false, error: parsedNew.error.issues[0].message };
    }
    if (!data?.current || typeof data.current !== "string") {
      return { success: false, error: "Current password is required" };
    }

    const user = await prisma.user.findUnique({
      where: { id: liveUser.id },
      select: { id: true, password: true },
    });

    if (!user || !user.password) return { success: false, error: "User not found" };

    const isValid = await bcrypt.compare(data.current, user.password);
    if (!isValid) return { success: false, error: "Incorrect current password" };

    const hashedPassword = await bcrypt.hash(parsedNew.data, SECURITY.BCRYPT_ROUNDS);
    await prisma.user.update({
      where: { id: liveUser.id },
      data: { password: hashedPassword },
    });

    return { success: true };
  } catch (error) {
    console.error("Error updating password:", error);
    return { success: false, error: "Failed to update password" };
  }
}

/**
 * Updates notification preferences.
 */
export async function updateNotificationPreferences(_prefs: any) {
  try {
    await requireActionContext();

    // TODO: Implement persistence to a UserPreferences model or JSON field
    return { success: false, error: "Notification preferences are not yet implemented." };
  } catch {
    return { success: false, error: "Failed to update preferences" };
  }
}
