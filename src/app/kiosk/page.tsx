import React from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { KioskClient } from "./components/kiosk-client";

export const metadata = {
  title: "Gym Entry Kiosk | Eagle Gym",
  description: "Fast self-check-in station for Eagle Gym members.",
};

const KIOSK_ALLOWED_ROLES = new Set(["RECEPTIONIST", "ADMIN", "MANAGER", "SUPER_ADMIN"]);

export default async function KioskPage() {
  const session = await auth();
  if (!session?.user || !KIOSK_ALLOWED_ROLES.has(session.user.role)) {
    redirect("/login");
  }

  return (
    <div className="h-full w-full overflow-hidden">
      <KioskClient />
    </div>
  );
}
