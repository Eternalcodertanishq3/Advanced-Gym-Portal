"use server";

import { prisma } from "@/lib/prisma";
import { SECURITY } from "@/lib/constants";
import { PasswordSchema } from "@/lib/validators";
import { NotificationService } from "@/lib/notification-service";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { rateLimit } from "@/lib/rate-limit";
import { z } from "zod";

const emailSchema = z.string().email();

function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 🦅 GymFlow SaaS — Password Reset & Email Verification Actions
 */

/**
 * 1. Request Password Reset Link
 */
export async function requestPasswordReset(emailInput: string) {
  try {
    const validated = emailSchema.safeParse(emailInput);
    if (!validated.success) {
      return { success: false, error: "Invalid email format" };
    }

    const email = validated.data.trim().toLowerCase();

    const rl = await rateLimit(`pw_reset:${email}`, 3, 300);
    if (!rl.success) {
      return { success: true }; // Don't reveal rate-limit to prevent enumeration
    }

    const user = await prisma.user.findUnique({ where: { email } });

    // Prevent email enumeration: return success even if user not found or inactive
    if (!user || user.deletedAt || user.status !== "ACTIVE") {
      return { success: true };
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expires = new Date(Date.now() + 3600000); // 1 Hour Expiry

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetToken: tokenHash,
        passwordResetExpires: expires,
      },
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    const resetUrl = `${appUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    const emailResult = await NotificationService.sendEmail({
      to: user.email,
      subject: "Reset your GymFlow SaaS Password",
      html: `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #f1f1f1; border-radius: 12px;">
          <h2 style="color: #f97316; font-size: 20px; font-weight: bold; margin-bottom: 16px;">GymFlow SaaS — Password Reset Request</h2>
          <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
            Hello ${escapeHtml(user.firstName)},<br/><br/>
            We received a request to reset your password. Click the button below to secure your account:
          </p>
          <div style="text-align: center; margin-bottom: 24px;">
            <a href="${resetUrl}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; font-size: 14px; font-weight: bold; border-radius: 8px; display: inline-block;">Reset Password</a>
          </div>
          <p style="color: #64748b; font-size: 11px; line-height: 1.6;">
            If you did not request a password reset, you can safely ignore this email. This link will expire in 1 hour.
          </p>
        </div>
      `,
    });

    if (!emailResult.success) {
      return { success: false, error: "Failed to deliver reset email" };
    }

    return { success: true };
  } catch (error: unknown) {
    console.error("Forgot password request error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 2. Reset Password using reset token
 */
export async function resetPasswordWithToken(token: string, newPasswordInput: string) {
  try {
    if (!token || typeof token !== "string") {
      return { success: false, error: "Missing reset token" };
    }

    const parsedPassword = PasswordSchema.safeParse(newPasswordInput);
    if (!parsedPassword.success) {
      return { success: false, error: parsedPassword.error.errors[0].message };
    }

    const tokenHash = hashToken(token.trim());
    const user = await prisma.user.findFirst({
      where: {
        passwordResetToken: tokenHash,
        passwordResetExpires: {
          gt: new Date(),
        },
        deletedAt: null,
      },
    });

    if (!user) {
      return { success: false, error: "Invalid or expired password reset token" };
    }

    const hashedPassword = await bcrypt.hash(parsedPassword.data, SECURITY.BCRYPT_ROUNDS);

    const updated = await prisma.user.updateMany({
      where: {
        id: user.id,
        passwordResetToken: tokenHash,
        passwordResetExpires: { gt: new Date() },
      },
      data: {
        password: hashedPassword,
        passwordResetToken: null,
        passwordResetExpires: null,
        passwordResetRequired: false,
      },
    });

    if (updated.count !== 1) {
      return { success: false, error: "Invalid or expired password reset token" };
    }

    return { success: true };
  } catch (error: unknown) {
    console.error("Token password reset error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 3. Send Email Verification Link
 */
export async function sendEmailVerification(emailInput: string) {
  try {
    const validated = emailSchema.safeParse(emailInput);
    if (!validated.success) {
      return { success: false, error: "Invalid email format" };
    }

    const email = validated.data.trim().toLowerCase();
    const rl = await rateLimit(`email_verify:${email}`, 3, 300);
    if (!rl.success) {
      return { success: true }; // Prevent enumeration
    }

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || user.deletedAt || user.emailVerified) {
      return { success: true }; // Prevent user enumeration
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: tokenHash,
      },
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    const verificationUrl = `${appUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;

    const emailResult = await NotificationService.sendEmail({
      to: user.email,
      subject: "Verify your GymFlow SaaS Account",
      html: `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #f1f1f1; border-radius: 12px;">
          <h2 style="color: #f97316; font-size: 20px; font-weight: bold; margin-bottom: 16px;">Welcome to GymFlow SaaS</h2>
          <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
            Hello ${escapeHtml(user.firstName)},<br/><br/>
            Thank you for registering. Please click the button below to verify your email address:
          </p>
          <div style="text-align: center; margin-bottom: 24px;">
            <a href="${verificationUrl}" style="background-color: #f97316; color: white; padding: 12px 24px; text-decoration: none; font-size: 14px; font-weight: bold; border-radius: 8px; display: inline-block;">Verify Email</a>
          </div>
          <p style="color: #64748b; font-size: 11px; line-height: 1.6;">
            If you did not create an account, you can safely ignore this email.
          </p>
        </div>
      `,
    });

    if (!emailResult.success) {
      return { success: false, error: "Failed to deliver verification email" };
    }

    return { success: true };
  } catch (error: unknown) {
    console.error("Verification email request error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 4. Verify Email using token
 */
export async function verifyEmailWithToken(token: string) {
  try {
    if (!token || typeof token !== "string") {
      return { success: false, error: "Missing verification token" };
    }

    const tokenHash = hashToken(token.trim());
    const user = await prisma.user.findUnique({
      where: { emailVerificationToken: tokenHash },
    });

    if (!user || user.deletedAt) {
      return { success: false, error: "Invalid email verification token" };
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: new Date(),
        emailVerificationToken: null,
      },
    });

    return { success: true };
  } catch (error: unknown) {
    console.error("Verify email error:", error);
    return { success: false, error: "Internal server error" };
  }
}
