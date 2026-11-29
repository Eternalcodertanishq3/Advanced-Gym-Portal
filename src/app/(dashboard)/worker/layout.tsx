import React from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";

const ALLOWED_ROLES = new Set(["WORKER", "ADMIN", "SUPER_ADMIN"]);

export default async function WorkerLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user || !ALLOWED_ROLES.has(session.user.role)) {
    redirect("/login");
  }

  return <>{children}</>;
}
