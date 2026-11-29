import { Role, UserStatus } from "@prisma/client";
import NextAuth, { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: Role;
      firstName: string;
      lastName: string;
      status: UserStatus;
      tenantId: string | null;
      branchId: string | null;
      passwordResetRequired?: boolean;
      impersonatorId?: string;
    } & DefaultSession["user"];
  }
  interface User {
    role: Role;
    firstName: string;
    lastName: string;
    status: UserStatus;
    tenantId?: string | null;
    branchId?: string | null;
    passwordResetRequired?: boolean;
    passwordStamp?: string | null;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    role: Role;
    firstName: string;
    lastName: string;
    tenantId: string | null;
    branchId: string | null;
    passwordResetRequired?: boolean;
    passwordStamp?: string | null;
  }
}
