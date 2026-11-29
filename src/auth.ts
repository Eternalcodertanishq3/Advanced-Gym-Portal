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
import { verifyHmacToken, getServerSigningSecret, extractClientIp } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";

// Constant-time dummy hash for non-existent / passwordless accounts
const DUMMY_BCRYPT_HASH = "$2a$12$C6UzMDM.H6dfI/f/IKcEeO6v7b0Q5J1P8l7qT3U9K9E7V6r4x5y6G";

function computePasswordStamp(passwordHash: string | null | undefined): string | null {
  if (!passwordHash) return null;
  try {
    const key = getServerSigningSecret("password-stamp");
    return crypto.createHmac("sha256", key).update(passwordHash).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

function splitOAuthName(name: string | null | undefined, fallbackEmail?: string | null) {
  const cleaned = (name || "").trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/);
    return {
      firstName: parts[0].slice(0, 50),
      lastName: (parts.slice(1).join(" ") || "Member").slice(0, 50),
    };
  }
  const local = (fallbackEmail || "Member").split("@")[0].replace(/[^a-zA-Z0-9]/g, "") || "Member";
  return { firstName: local.slice(0, 50), lastName: "Member" };
}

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
        let subdomainTenantId: string | null = null;
        try {
          const { headers } = await import("next/headers");
          const headersList = await headers();
          const subdomain = headersList.get("x-tenant-subdomain");
          if (subdomain) {
            const tenant = await prisma.tenant.findUnique({
              where: { subdomain },
              select: { id: true, isActive: true, saasStatus: true },
            });
            if (!tenant || !tenant.isActive || tenant.saasStatus !== "ACTIVE") {
              return false;
            }
            subdomainTenantId = tenant.id;
          }
        } catch {
          // Ignore outside request header context
        }

        if (user?.email) {
          const normalizedEmail = user.email.trim().toLowerCase();
          const existing = await prisma.user.findUnique({
            where: { email: normalizedEmail },
            select: { id: true, status: true, deletedAt: true, tenantId: true, role: true },
          });
          if (existing) {
            if (existing.deletedAt || existing.status !== "ACTIVE") {
              return false;
            }
            if (
              subdomainTenantId &&
              existing.role !== "SUPER_ADMIN" &&
              existing.tenantId !== subdomainTenantId
            ) {
              return false;
            }
          } else {
            const names = splitOAuthName(user.name, normalizedEmail);
            user.firstName = user.firstName || names.firstName;
            user.lastName = user.lastName || names.lastName;
            user.tenantId = subdomainTenantId;
          }
        }
      }
      return true;
    },
    async session({ session, token }) {
      if (token && session.user) {
        // Verify actor still exists, is active, role/tenant unchanged, and password not reset
        const liveActor = await prisma.user.findUnique({
          where: { id: token.id as string },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
            status: true,
            deletedAt: true,
            tenantId: true,
            branchId: true,
            passwordResetRequired: true,
            password: true,
          },
        });

        const passwordChanged =
          Boolean(token.passwordStamp) &&
          computePasswordStamp(liveActor?.password) !== token.passwordStamp;

        if (
          !liveActor ||
          liveActor.deletedAt ||
          liveActor.status !== "ACTIVE" ||
          passwordChanged ||
          liveActor.role !== token.role ||
          (liveActor.tenantId ?? null) !== (token.tenantId ?? null)
        ) {
          (session as any).user = undefined;
          return session;
        }

        session.user.role = liveActor.role as any;
        session.user.id = liveActor.id;
        session.user.email = liveActor.email;
        session.user.firstName = liveActor.firstName;
        session.user.lastName = liveActor.lastName;
        session.user.status = liveActor.status;
        session.user.tenantId = liveActor.tenantId ?? null;
        session.user.branchId = liveActor.branchId ?? null;
        session.user.passwordResetRequired = liveActor.passwordResetRequired;

        // Verified HMAC-signed impersonation check using LIVE actor role & tenant
        const isOriginalAdmin = liveActor.role === "SUPER_ADMIN" || liveActor.role === "ADMIN";
        if (isOriginalAdmin) {
          try {
            const { cookies } = await import("next/headers");
            const cookieStore = await cookies();
            const rawImpersonationToken = cookieStore.get("impersonated_user_id")?.value;

            if (rawImpersonationToken) {
              const verified = verifyHmacToken<{
                targetUserId: string;
                impersonatorId: string;
                targetRole?: string;
              }>(rawImpersonationToken, "impersonation");

              if (
                verified &&
                verified.impersonatorId === liveActor.id &&
                verified.targetUserId !== liveActor.id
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
                  (liveActor.role === "SUPER_ADMIN" ||
                    (liveActor.role === "ADMIN" &&
                      Boolean(liveActor.tenantId) &&
                      targetUser.tenantId === liveActor.tenantId &&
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
                  session.user.impersonatorId = liveActor.id;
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
      async authorize(credentials, request) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const normalizedEmail = (credentials.email as string).trim().toLowerCase();
        const clientIp = request?.headers ? extractClientIp(request.headers) : "unknown";

        const [userIpRl, ipRl] = await Promise.all([
          rateLimit(`auth:cred:${normalizedEmail}:${clientIp}`, 10, 300, { failClosed: true }),
          rateLimit(`auth:cred_ip:${clientIp}`, 30, 300, { failClosed: true }),
        ]);

        if (!userIpRl.success || !ipRl.success) {
          throw new Error("TOO_MANY_ATTEMPTS");
        }

        const user = await prisma.user.findUnique({
          where: { email: normalizedEmail },
        });

        // Constant-time password verification even when user or password hash is absent
        const targetHash = user?.password || DUMMY_BCRYPT_HASH;
        const passwordsMatch = await bcryptjs.compare(credentials.password as string, targetHash);

        if (!user || !user.password || user.deletedAt || !passwordsMatch) {
          return null;
        }

        // Only evaluate account status & 2FA AFTER password verification succeeds (prevents status/2FA oracles)
        if (user.status !== "ACTIVE") {
          throw new Error("ACCOUNT_DISABLED");
        }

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
          passwordStamp: computePasswordStamp(user.password),
        };
      },
    }),
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
      profile(profile) {
        const names = splitOAuthName(profile.name, profile.email);
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email,
          image: profile.picture,
          firstName: profile.given_name || names.firstName,
          lastName: profile.family_name || names.lastName,
          role: "MEMBER" as any,
          status: "ACTIVE" as any,
        };
      },
    }),
    GitHub({
      clientId: process.env.AUTH_GITHUB_ID,
      clientSecret: process.env.AUTH_GITHUB_SECRET,
      profile(profile) {
        const names = splitOAuthName(profile.name || profile.login, profile.email);
        return {
          id: String(profile.id),
          name: profile.name || profile.login,
          email: profile.email,
          image: profile.avatar_url,
          firstName: names.firstName,
          lastName: names.lastName,
          role: "MEMBER" as any,
          status: "ACTIVE" as any,
        };
      },
    }),
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
      profile(profile) {
        const names = splitOAuthName(profile.name, profile.email);
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email,
          firstName: names.firstName,
          lastName: names.lastName,
          role: "MEMBER" as any,
          status: "ACTIVE" as any,
        };
      },
    }),
    Apple({
      clientId: process.env.AUTH_APPLE_ID,
      clientSecret: process.env.AUTH_APPLE_SECRET,
      profile(profile) {
        const names = splitOAuthName(profile.name, profile.email);
        return {
          id: profile.sub,
          name: profile.name || profile.email,
          email: profile.email,
          firstName: names.firstName,
          lastName: names.lastName,
          role: "MEMBER" as any,
          status: "ACTIVE" as any,
        };
      },
    }),
    Resend({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM || "GymFlow SaaS <noreply@gymflow.io>",
    }),
    Passkey,
  ],
});
