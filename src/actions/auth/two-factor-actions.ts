"use server";

import { prisma } from "@/lib/prisma";
import { NotificationService } from "@/lib/notification-service";
import {
  signHmacToken,
  verifyHmacToken,
  verifyActiveSession,
  getRequestClientIp,
} from "@/lib/action-utils";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { cookies } from "next/headers";
import { rateLimit } from "@/lib/rate-limit";

/**
 * 🦅 GymFlow SaaS — Multi-Factor Authentication (2FA) Actions
 */

const MAX_OTP_ATTEMPTS = 5;

function hashOtp(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 1. Check if 2FA is required and generate OTP if enabled
 */
export async function check2FARequired(emailInput: string, passwordInput: string) {
  try {
    if (!emailInput || !passwordInput) {
      return { success: false, error: "Email and password are required" };
    }

    const email = emailInput.trim().toLowerCase();
    const clientIp = await getRequestClientIp();

    const [ipEmailRl, emailRl] = await Promise.all([
      rateLimit(`2fa_check:${email}:${clientIp}`, 5, 60, { failClosed: true }),
      rateLimit(`2fa_check_email:${email}`, 20, 600, { failClosed: true }),
    ]);
    if (!ipEmailRl.success || !emailRl.success) {
      return { success: false, error: "Too many attempts. Please try again later." };
    }

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.password || user.deletedAt) {
      return { success: false, error: "Invalid email or password" };
    }

    const passwordMatches = await bcrypt.compare(passwordInput, user.password);
    if (!passwordMatches) {
      return { success: false, error: "Invalid email or password" };
    }

    // Check account status
    if (user.status !== "ACTIVE") {
      return { success: false, error: "Account is suspended or inactive" };
    }

    if (!user.twoFactorEnabled) {
      return { success: true, requires2FA: false };
    }

    // Generate secure 6-digit OTP and store hashed value + attempt counter
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expires = new Date(Date.now() + 300000); // 5-minute expiry

    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorCode: `${hashOtp(otp)}:0`,
        twoFactorExpires: expires,
      },
    });

    const emailResult = await NotificationService.sendEmail({
      to: user.email,
      subject: "Your 2FA Verification Code",
      html: `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #f1f1f1; border-radius: 12px;">
          <h2 style="color: #f97316; font-size: 20px; font-weight: bold; margin-bottom: 16px;">GymFlow SaaS — Multi-Factor Authentication</h2>
          <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
            Hello ${escapeHtml(user.firstName)},<br/><br/>
            Your one-time 2FA security verification code is:
          </p>
          <div style="text-align: center; margin-bottom: 24px;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 4px; color: #f97316; background-color: #fcf6f0; padding: 12px 30px; border-radius: 12px; display: inline-block;">${otp}</span>
          </div>
          <p style="color: #64748b; font-size: 11px; line-height: 1.6;">
            This code will expire in 5 minutes. If you did not trigger this request, please secure your password immediately.
          </p>
        </div>
      `,
    });

    if (!emailResult.success) {
      return { success: false, error: "Failed to send 2FA verification email" };
    }

    // Bind a short-lived challenge cookie so resend2FAOtp requires a valid password check
    const challengeToken = signHmacToken(
      { userId: user.id, email: user.email },
      "2fa-challenge",
      300000,
    );
    const cookieStore = await cookies();
    cookieStore.set("gf_2fa_challenge", challengeToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 300,
      path: "/",
    });

    return { success: true, requires2FA: true };
  } catch (error: unknown) {
    console.error("2FA Pre-verification error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 2. Validate OTP code for Login and issue a single-use server-signed proof token
 */
export async function verify2FAOtp(emailInput: string, otpInput: string) {
  try {
    if (!emailInput || !otpInput) {
      return { success: false, error: "Email and OTP are required" };
    }

    const email = emailInput.trim().toLowerCase();
    const cleanedOtp = otpInput.trim();
    if (!/^\d{6}$/.test(cleanedOtp)) {
      return { success: false, error: "Verification code must be 6 digits." };
    }

    const clientIp = await getRequestClientIp();
    const [ipEmailRl, emailRl] = await Promise.all([
      rateLimit(`2fa_verify:${email}:${clientIp}`, 5, 300, { failClosed: true }),
      rateLimit(`2fa_verify_email:${email}`, 20, 900, { failClosed: true }),
    ]);
    if (!ipEmailRl.success || !emailRl.success) {
      return { success: false, error: "Too many verification attempts. Please wait 5 minutes." };
    }

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.twoFactorCode || !user.twoFactorExpires || user.deletedAt) {
      return { success: false, error: "No active 2FA request found for this account" };
    }

    if (user.twoFactorExpires < new Date()) {
      await prisma.user.update({
        where: { id: user.id },
        data: { twoFactorCode: null, twoFactorExpires: null },
      });
      return { success: false, error: "2FA code has expired. Please request a new one." };
    }

    if (user.twoFactorCode.startsWith("verified:")) {
      return { success: false, error: "2FA code has already been consumed. Please sign in again." };
    }

    const [storedHash, attemptsRaw] = user.twoFactorCode.split(":");
    const attempts = Number(attemptsRaw || "0");

    if (!storedHash || attempts >= MAX_OTP_ATTEMPTS) {
      await prisma.user.update({
        where: { id: user.id },
        data: { twoFactorCode: null, twoFactorExpires: null },
      });
      return {
        success: false,
        error: "Too many invalid verification attempts. Please request a new code.",
      };
    }

    const incomingHash = hashOtp(cleanedOtp);
    if (!timingSafeHexEqual(storedHash, incomingHash)) {
      const nextAttempts = attempts + 1;
      // Atomic Compare-And-Swap increment so concurrent OTP guesses cannot race past MAX_OTP_ATTEMPTS
      await prisma.user.updateMany({
        where: { id: user.id, twoFactorCode: `${storedHash}:${attempts}` },
        data:
          nextAttempts >= MAX_OTP_ATTEMPTS
            ? { twoFactorCode: null, twoFactorExpires: null }
            : { twoFactorCode: `${storedHash}:${nextAttempts}` },
      });
      return { success: false, error: "Invalid verification code. Please try again." };
    }

    // Issue single-use proof token bound to userId & DB nonce hash (2-minute TTL)
    const nonce = crypto.randomBytes(32).toString("hex");
    const nonceHash = hashOtp(nonce);

    const claimed = await prisma.user.updateMany({
      where: { id: user.id, twoFactorCode: `${storedHash}:${attempts}` },
      data: {
        twoFactorCode: `verified:${nonceHash}`,
        twoFactorExpires: new Date(Date.now() + 120000),
      },
    });
    if (claimed.count !== 1) {
      return { success: false, error: "Verification conflict. Please request a new code." };
    }

    const verificationToken = signHmacToken(
      { userId: user.id, email: user.email, nonce },
      "2fa-proof",
      120000,
    );

    const cookieStore = await cookies();
    cookieStore.set("gf_2fa_proof", verificationToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 120,
      path: "/",
    });
    cookieStore.delete("gf_2fa_challenge");

    return { success: true, verificationToken };
  } catch (error: unknown) {
    console.error("2FA Verification error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 3. Resend 2FA OTP using active challenge cookie
 */
export async function resend2FAOtp(emailInput?: string) {
  try {
    const cookieStore = await cookies();
    const challengeToken = cookieStore.get("gf_2fa_challenge")?.value;
    const challenge = verifyHmacToken<{ userId: string; email: string }>(
      challengeToken,
      "2fa-challenge",
    );

    if (!challenge) {
      return {
        success: false,
        error: "Your 2FA session expired. Please enter your password again.",
      };
    }

    if (emailInput && emailInput.trim().toLowerCase() !== challenge.email) {
      return { success: false, error: "Email does not match active 2FA challenge." };
    }

    const rl = await rateLimit(`2fa_resend:${challenge.email}`, 3, 120);
    if (!rl.success) {
      return { success: false, error: "Please wait before requesting another code." };
    }

    const user = await prisma.user.findUnique({
      where: { id: challenge.userId },
      select: { id: true, email: true, firstName: true, status: true, deletedAt: true },
    });

    if (!user || user.deletedAt || user.status !== "ACTIVE") {
      return { success: false, error: "Account unavailable." };
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const expires = new Date(Date.now() + 300000);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorCode: `${hashOtp(otp)}:0`,
        twoFactorExpires: expires,
      },
    });

    const emailResult = await NotificationService.sendEmail({
      to: user.email,
      subject: "Your New 2FA Verification Code",
      html: `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #f1f1f1; border-radius: 12px;">
          <h2 style="color: #f97316; font-size: 20px; font-weight: bold; margin-bottom: 16px;">GymFlow SaaS — Multi-Factor Authentication</h2>
          <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-bottom: 24px;">
            Hello ${escapeHtml(user.firstName)},<br/><br/>
            Your new one-time 2FA security verification code is:
          </p>
          <div style="text-align: center; margin-bottom: 24px;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 4px; color: #f97316; background-color: #fcf6f0; padding: 12px 30px; border-radius: 12px; display: inline-block;">${otp}</span>
          </div>
          <p style="color: #64748b; font-size: 11px; line-height: 1.6;">
            This code will expire in 5 minutes.
          </p>
        </div>
      `,
    });

    if (!emailResult.success) {
      return { success: false, error: "Failed to send 2FA verification email" };
    }

    return { success: true };
  } catch (error: unknown) {
    console.error("Resend 2FA OTP error:", error);
    return { success: false, error: "Internal server error" };
  }
}

/**
 * 4. Toggle 2FA settings for the logged-in user
 */
export async function toggleUser2FA(enabled: boolean) {
  try {
    const liveUser = await verifyActiveSession();

    await prisma.user.update({
      where: { id: liveUser.id },
      data: {
        twoFactorEnabled: Boolean(enabled),
        ...(enabled ? {} : { twoFactorCode: null, twoFactorExpires: null }),
      },
    });

    return { success: true };
  } catch (error: unknown) {
    console.error("Toggle 2FA error:", error);
    return { success: false, error: "Failed to update 2FA settings" };
  }
}
