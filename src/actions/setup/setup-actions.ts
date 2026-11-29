"use server";

import prisma from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { EmailSchema, NameSchema, PasswordSchema } from "@/lib/validators";
import { getRequestClientIp } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const SetupSuperAdminSchema = z.object({
  firstName: NameSchema,
  lastName: NameSchema,
  email: EmailSchema,
  password: PasswordSchema,
  setupToken: z.string().optional(),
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
    const clientIp = await getRequestClientIp();
    const rl = await rateLimit(`setup:init:${clientIp}`, 5, 300, { failClosed: true });
    if (!rl.success) {
      return { success: false, error: "Too many setup attempts. Please wait and retry." };
    }

    const data = SetupSuperAdminSchema.parse(rawData);

    const configuredToken = process.env.SETUP_TOKEN;
    if (configuredToken) {
      const provided = data.setupToken || "";
      const bufA = Buffer.from(provided, "utf8");
      const bufB = Buffer.from(configuredToken, "utf8");
      if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
        return { success: false, error: "Invalid setup authorization token." };
      }
    }

    const normalizedEmail = data.email.trim().toLowerCase();
    const hashedPassword = await bcrypt.hash(data.password, SECURITY.BCRYPT_ROUNDS);

    const user = await prisma.$transaction(
      async (tx) => {
        const exists = await tx.superAdmin.count();
        if (exists > 0) {
          throw new Error("ALREADY_INITIALIZED");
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
      return { success: false, error: error.issues[0].message };
    }
    if (error instanceof Error && error.message === "ALREADY_INITIALIZED") {
      return { success: false, error: "System already has a Super Admin." };
    }
    return {
      success: false,
      error: "Failed to create master account",
    };
  }
}
