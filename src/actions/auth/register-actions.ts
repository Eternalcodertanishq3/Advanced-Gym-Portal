"use server";

import { prisma } from "@/lib/prisma";
import bcryptjs from "bcryptjs";
import { z } from "zod";
import { SECURITY } from "@/lib/constants";
import { NameSchema, PasswordSchema } from "@/lib/validators";
import { extractClientIp } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";

const RegisterSchema = z.object({
  firstName: NameSchema,
  lastName: NameSchema,
  email: z.string().email("Invalid email address"),
  phone: z.string().trim().min(10, "Phone number must be at least 10 digits").max(15),
  password: PasswordSchema,
});

export async function registerUser(rawValues: z.infer<typeof RegisterSchema>) {
  try {
    // 1. Validate inputs
    const data = RegisterSchema.parse(rawValues);
    const normalizedEmail = data.email.trim().toLowerCase();
    const normalizedPhone = data.phone.trim();

    const { headers } = await import("next/headers");
    const headersList = await headers();
    const clientIp = extractClientIp(headersList);

    const [ipEmailRl, ipRl] = await Promise.all([
      rateLimit(`register:${normalizedEmail}:${clientIp}`, 5, 300, { failClosed: true }),
      rateLimit(`register_ip:${clientIp}`, 15, 300, { failClosed: true }),
    ]);
    if (!ipEmailRl.success || !ipRl.success) {
      return { success: false, error: "Too many registration attempts. Please try again later." };
    }

    const tenantSubdomain = headersList.get("x-tenant-subdomain");

    // Resolve tenant cleanly from middleware-verified subdomain (never trust raw x-tenant-id)
    let resolvedTenantId: string | undefined;
    if (tenantSubdomain) {
      const tenant = await prisma.tenant.findUnique({
        where: { subdomain: tenantSubdomain },
        select: { id: true, isActive: true, saasStatus: true },
      });
      if (!tenant || !tenant.isActive || tenant.saasStatus !== "ACTIVE") {
        return { success: false, error: "Invalid or inactive gym portal." };
      }
      resolvedTenantId = tenant.id;
    }

    // 2. Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email: normalizedEmail }, { phone: normalizedPhone }],
      },
    });

    if (existingUser) {
      return {
        success: false,
        error: "An account with these credentials already exists.",
      };
    }

    // 3. Hash password
    const hashedPassword = await bcryptjs.hash(data.password, SECURITY.BCRYPT_ROUNDS);

    // 4. Create User and Member within a transaction
    const user = await prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          tenantId: resolvedTenantId,
          firstName: data.firstName,
          lastName: data.lastName,
          email: normalizedEmail,
          phone: normalizedPhone,
          password: hashedPassword,
          role: "MEMBER",
          status: "ACTIVE",
        },
      });

      await tx.member.create({
        data: {
          userId: newUser.id,
          tenantId: resolvedTenantId,
          status: "PENDING",
        },
      });

      return newUser;
    });

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
      },
    };
  } catch (error: unknown) {
    console.error("User registration failed:", error);
    if (error instanceof z.ZodError) {
      return { success: false, error: error.issues[0].message };
    }
    return {
      success: false,
      error: "Failed to create user account.",
    };
  }
}
