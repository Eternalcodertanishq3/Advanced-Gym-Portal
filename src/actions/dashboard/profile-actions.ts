"use server";

import { verifyActiveSession } from "@/lib/action-utils";
import { prisma } from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { PasswordSchema } from "@/lib/validators";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";
import { z } from "zod";

const profileSchema = z.object({
  firstName: z.string().trim().min(2, "First name must be at least 2 characters").max(50),
  lastName: z.string().trim().min(2, "Last name must be at least 2 characters").max(50),
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  phone: z.string().trim().max(20).optional().nullable(),
});

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: PasswordSchema,
    confirmPassword: z.string().min(1, "Please confirm your new password"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

export async function updateProfile(formData: FormData) {
  let liveUser;
  try {
    liveUser = await verifyActiveSession();
  } catch {
    return { error: "Unauthorized" };
  }

  const rawData = {
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    email: formData.get("email"),
    phone: formData.get("phone"),
  };

  const validated = profileSchema.safeParse(rawData);
  if (!validated.success) {
    return { error: validated.error.issues[0].message };
  }

  try {
    const existing = await prisma.user.findUnique({
      where: { id: liveUser.id },
      select: { email: true },
    });
    if (!existing) return { error: "User not found" };

    const emailChanged = existing.email.toLowerCase() !== validated.data.email.toLowerCase();

    await prisma.user.update({
      where: { id: liveUser.id },
      data: {
        ...validated.data,
        ...(emailChanged ? { emailVerified: null } : {}),
      },
    });

    revalidatePath("/(dashboard)", "layout");
    return {
      success: true,
      message: emailChanged
        ? "Profile updated. Please verify your new email address."
        : "Profile updated successfully",
    };
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return { error: "Email or phone already in use" };
    }
    return { error: "Failed to update profile" };
  }
}

export async function changePassword(formData: FormData) {
  let liveUser;
  try {
    liveUser = await verifyActiveSession();
  } catch {
    return { error: "Unauthorized" };
  }

  const rawData = Object.fromEntries(formData.entries());
  const validated = passwordSchema.safeParse(rawData);

  if (!validated.success) {
    return { error: validated.error.issues[0].message };
  }

  const { currentPassword, newPassword } = validated.data;

  try {
    const user = await prisma.user.findUnique({
      where: { id: liveUser.id },
      select: { id: true, password: true },
    });

    if (!user) return { error: "User not found" };
    if (!user.password) {
      return {
        error:
          "This account does not use a password login (OAuth/Magic Link active). Contact support to add a password.",
      };
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.password);
    if (!passwordMatch) return { error: "Incorrect current password" };

    const hashedPassword = await bcrypt.hash(newPassword, SECURITY.BCRYPT_ROUNDS);

    await prisma.user.update({
      where: { id: liveUser.id },
      data: { password: hashedPassword },
    });

    return { success: true, message: "Password changed successfully" };
  } catch {
    return { error: "Failed to change password" };
  }
}

export async function requestAccountDeletion() {
  let liveUser;
  try {
    liveUser = await verifyActiveSession();
  } catch {
    return { error: "Unauthorized" };
  }

  try {
    const member = await prisma.member.findFirst({
      where: { userId: liveUser.id },
      include: {
        subscription: true,
      },
    });

    const hasActiveSubscription =
      member && member.subscription && member.subscription.status === "ACTIVE";

    await prisma.user.update({
      where: { id: liveUser.id },
      data: {
        deletionRequested: true,
        deletionRequestedAt: new Date(),
      },
    });

    if (hasActiveSubscription) {
      return {
        success: true,
        message:
          "Account deletion requested. Please ensure you cancel any active subscriptions to prevent recurring charges.",
      };
    }

    return {
      success: true,
      message:
        "Your account deletion request has been submitted. Our compliance team will process it shortly.",
    };
  } catch (error) {
    return { error: "Failed to submit deletion request" };
  }
}
