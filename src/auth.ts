import NextAuth from "next-auth";
// Force IDE re-evaluation
import { PrismaAdapter } from "@auth/prisma-adapter";
import CredentialsProvider from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import Apple from "next-auth/providers/apple";
import Resend from "next-auth/providers/resend";
import Passkey from "next-auth/providers/passkey";
import bcryptjs from "bcryptjs";
import crypto from "crypto";
import prisma from "@/lib/prisma";
import { authConfig } from "./auth.config";
import { verifyHmacToken } from "@/lib/action-utils";

export const {
  handlers: { GET, POST },
  auth,
  signIn,
  signOut,
} = NextAuth({
  ...authConfig,
  experimental: {
    enableWebAuthn: true,
  },
  adapter: PrismaAdapter(prisma) as any,
  session: { strategy: "jwt" },
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ user, account }) {
      if (account && account.provider !== "credentials") {
        // Block OAuth/Passkey/Resend sign-in for suspended/inactive/deleted users
        if (user?.email) {
          const existing = await prisma.user.findUnique({
            where: { email: user.email.toLowerCase() },
            select: { id: true, status: true, deletedAt: true },
          });
          if (existing && (existing.deletedAt || existing.status !== "ACTIVE")) {
            return false;
          }
        }
      }
      return true;
    },
    async session({ session, token }) {
      if (token && session.user) {
        session.user.role = token.role as any;
        session.user.id = token.id as string;
        session.user.firstName = token.firstName as string;
        session.user.lastName = token.lastName as string;
        session.user.tenantId = (token.tenantId as string | null) ?? null;
        session.user.branchId = (token.branchId as string | null) ?? null;
        session.user.passwordResetRequired = token.passwordResetRequired as boolean | undefined;

        // Verified HMAC-signed impersonation check (runs on Node server)
        const isOriginalAdmin = token.role === "SUPER_ADMIN" || token.role === "ADMIN";
        if (isOriginalAdmin) {
          try {
            const { cookies } = await import("next/headers");
            const cookieStore = await cookies();
            const rawImpersonationToken = cookieStore.get("impersonated_user_id")?.value;

            if (rawImpersonationToken) {
              const verified = verifyHmacToken<{
                targetUserId: string;
                impersonatorId: string;
              }>(rawImpersonationToken, "impersonation");

              if (
                verified &&
                verified.impersonatorId === token.id &&
                verified.targetUserId !== token.id
              ) {
                const targetUser = await prisma.user.findUnique({
                  where: { id: verified.targetUserId },
                  select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    role: true,
                    tenantId: true,
                    branchId: true,
                    status: true,
                    deletedAt: true,
                  },
                });

                const allowedForActor =
                  targetUser &&
                  !targetUser.deletedAt &&
                  targetUser.status === "ACTIVE" &&
                  (token.role === "SUPER_ADMIN" ||
                    (token.role === "ADMIN" &&
                      Boolean(token.tenantId) &&
                      targetUser.tenantId === token.tenantId &&
                      targetUser.role !== "SUPER_ADMIN" &&
                      targetUser.role !== "ADMIN"));

                if (allowedForActor && targetUser) {
                  session.user.id = targetUser.id;
                  session.user.email = targetUser.email;
                  session.user.name = `${targetUser.firstName} ${targetUser.lastName}`;
                  session.user.firstName = targetUser.firstName;
                  session.user.lastName = targetUser.lastName;
                  session.user.role = targetUser.role as any;
                  session.user.status = targetUser.status;
                  session.user.tenantId = targetUser.tenantId;
                  session.user.branchId = targetUser.branchId;
                  session.user.impersonatorId = token.id as string;
                }
              }
            }
          } catch (err) {
            console.error("Failed to load impersonation profile:", err);
          }
        }
      }
      return session;
    },
  },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        twoFactorToken: { label: "TwoFactorToken", type: "text" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const normalizedEmail = (credentials.email as string).trim().toLowerCase();
        const user = await prisma.user.findUnique({
          where: { email: normalizedEmail },
        });

        if (!user || !user.password || user.deletedAt) {
          return null;
        }

        // Block suspended or inactive accounts
        if (user.status !== "ACTIVE") {
          throw new Error("ACCOUNT_DISABLED");
        }

        const passwordsMatch = await bcryptjs.compare(
          credentials.password as string,
          user.password,
        );

        if (!passwordsMatch) {
          return null;
        }

        // If 2FA is enabled, require a server-signed, single-use 2FA proof token
        if (user.twoFactorEnabled) {
          const { cookies } = await import("next/headers");
          const cookieStore = await cookies();
          const proofToken =
            (credentials.twoFactorToken as string | undefined) ||
            cookieStore.get("gf_2fa_proof")?.value;

          const verified = verifyHmacToken<{ userId: string; email: string; nonce: string }>(
            proofToken,
            "2fa-proof",
          );

          if (!verified || verified.userId !== user.id || !verified.nonce) {
            throw new Error("2FA_REQUIRED");
          }

          const nonceHash = crypto.createHash("sha256").update(verified.nonce).digest("hex");
          const consumed = await prisma.user.updateMany({
            where: {
              id: user.id,
              twoFactorCode: `verified:${nonceHash}`,
              twoFactorExpires: { gt: new Date() },
            },
            data: {
              twoFactorCode: null,
              twoFactorExpires: null,
            },
          });

          if (consumed.count !== 1) {
            throw new Error("2FA_REQUIRED");
          }

          try {
            cookieStore.delete("gf_2fa_proof");
          } catch {
            // Safe ignore if response cookies are immutable in context
          }
        }

        return {
          id: user.id,
          email: user.email,
          name: `${user.firstName} ${user.lastName}`,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          status: user.status,
          tenantId: user.tenantId ?? null,
          branchId: user.branchId ?? null,
          passwordResetRequired: user.passwordResetRequired,
        };
      },
    }),
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
    }),
    GitHub({
      clientId: process.env.AUTH_GITHUB_ID,
      clientSecret: process.env.AUTH_GITHUB_SECRET,
    }),
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
    }),
    Apple({
      clientId: process.env.AUTH_APPLE_ID,
      clientSecret: process.env.AUTH_APPLE_SECRET,
    }),
    Resend({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM || "GymFlow SaaS <noreply@gymflow.io>",
    }),
    Passkey,
  ],
});
