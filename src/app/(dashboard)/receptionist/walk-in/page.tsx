import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { UserCheck } from "lucide-react";
import { WalkInForm } from "./components/walk-in-form";

export const dynamic = "force-dynamic";

export default async function ReceptionistWalkInPage() {
  const session = await auth();
  if (
    !session?.user ||
    (session.user.role !== "RECEPTIONIST" &&
      session.user.role !== "ADMIN" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    redirect("/login");
  }

  return (
    <div className="flex max-w-4xl flex-col gap-6 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Quick Walk-In Registration</h1>
        <p className="text-sm text-muted-foreground">
          Fast desk onboarding for new trial walk-in clients and guest consultations.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UserCheck className="h-5 w-5 text-primary" />
            Walk-In Information
          </CardTitle>
          <CardDescription>
            Instant registration with auto-generated visitor pass code
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WalkInForm />
        </CardContent>
      </Card>
    </div>
  );
}
