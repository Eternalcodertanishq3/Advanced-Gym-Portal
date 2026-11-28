"use server";

import { prisma } from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { PasswordSchema } from "@/lib/validators";
import { verifyActiveSession } from "@/lib/action-utils";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";

export async function resetInitialPassword(newPassword: string) {
  try {
    const liveUser = await verifyActiveSession();

    const parsed = PasswordSchema.safeParse(newPassword);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors[0].message };
    }

    const dbUser = await prisma.user.findUnique({
      where: { id: liveUser.id },
      select: { passwordResetRequired: true },
    });

    if (!dbUser?.passwordResetRequired) {
      return {
        success: false,
        error: "Initial password reset is not pending for this account.",
      };
    }

    const hashedPassword = await bcrypt.hash(parsed.data, SECURITY.BCRYPT_ROUNDS);

    await prisma.user.update({
      where: { id: liveUser.id },
      data: {
        password: hashedPassword,
        passwordResetRequired: false,
      },
    });

    revalidatePath("/");
    return { success: true };
  } catch (error: unknown) {
    console.error("Password reset error:", error);
    return { success: false, error: "Failed to reset password" };
  }
}
