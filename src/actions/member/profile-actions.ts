"use server";

import { auth } from "@/auth";
import prisma from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";

/**
 * Updates the user's password.
 */
export async function updatePassword(data: { current: string; new: string }) {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
    });

    if (!user || !user.password) return { success: false, error: "User not found" };

    const isValid = await bcrypt.compare(data.current, user.password);
    if (!isValid) return { success: false, error: "Incorrect current password" };

    const hashedPassword = await bcrypt.hash(data.new, SECURITY.BCRYPT_ROUNDS);
    await prisma.user.update({
      where: { id: session.user.id },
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
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    // TODO: Implement persistence to a UserPreferences model or JSON field
    return { success: false, error: "Notification preferences are not yet implemented." };
  } catch (error: unknown) {
    return { success: false, error: "Failed to update preferences" };
  }
}
