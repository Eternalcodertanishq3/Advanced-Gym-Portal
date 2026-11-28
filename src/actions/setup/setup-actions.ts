"use server";

import prisma from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { EmailSchema, NameSchema, PasswordSchema } from "@/lib/validators";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const SetupSuperAdminSchema = z.object({
  firstName: NameSchema,
  lastName: NameSchema,
  email: EmailSchema,
  password: PasswordSchema,
});

/**
 * Checks if the system requires initial setup (no super admins exist).
 */
export async function isSetupRequired() {
  try {
    const superAdminCount = await prisma.superAdmin.count();
    return superAdminCount === 0;
  } catch (error) {
    console.error("Setup check failed:", error);
    return false; // Fail safe to avoid infinite redirects if DB is down
  }
}

/**
 * Creates the very first Super Admin account atomically.
 * This can only be called if no Super Admins exist.
 */
export async function createInitialSuperAdmin(rawData: unknown) {
  try {
    const data = SetupSuperAdminSchema.parse(rawData);
    const normalizedEmail = data.email.trim().toLowerCase();
    const hashedPassword = await bcrypt.hash(data.password, SECURITY.BCRYPT_ROUNDS);

    const user = await prisma.$transaction(
      async (tx) => {
        const exists = await tx.superAdmin.count();
        if (exists > 0) {
          throw new Error("System already has a Super Admin.");
        }

        return tx.user.create({
          data: {
            firstName: data.firstName,
            lastName: data.lastName,
            email: normalizedEmail,
            password: hashedPassword,
            role: "SUPER_ADMIN",
            status: "ACTIVE",
            passwordResetRequired: false,
            superAdmin: {
              create: {},
            },
          },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
          },
        });
      },
      { isolationLevel: "Serializable" },
    );

    revalidatePath("/");
    return { success: true, user };
  } catch (error: unknown) {
    console.error("Setup failed:", error);
    if (error instanceof z.ZodError) {
      return { success: false, error: error.errors[0].message };
    }
    return {
      success: false,
      error:
        (error instanceof Error ? error.message : String(error)) ||
        "Failed to create master account",
    };
  }
}
