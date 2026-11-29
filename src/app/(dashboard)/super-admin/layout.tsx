import React from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { SuperAdminShell } from "./components/super-admin-shell";

export default async function SuperAdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user || session.user.role !== "SUPER_ADMIN") {
    redirect("/login");
  }

  return <SuperAdminShell>{children}</SuperAdminShell>;
}
