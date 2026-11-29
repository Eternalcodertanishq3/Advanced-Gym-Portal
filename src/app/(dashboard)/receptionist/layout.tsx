import React from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";

const ALLOWED_ROLES = new Set(["RECEPTIONIST", "ADMIN", "MANAGER", "SUPER_ADMIN"]);

export default async function ReceptionistLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user || !ALLOWED_ROLES.has(session.user.role)) {
    redirect("/login");
  }

  return <>{children}</>;
}
