import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { UserPlus, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { CreateAdminForm } from "./components/create-admin-form";

export const dynamic = "force-dynamic";

export default async function SuperAdminCreateAdminPage() {
  const session = await auth();
  if (!session?.user || session.user.role !== "SUPER_ADMIN") {
    redirect("/login");
  }

  const branches = await prisma.branch.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 100,
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      <div>
        <Link href="/super-admin/admins">
          <Button variant="ghost" size="sm" className="mb-2 gap-2">
            <ArrowLeft className="h-4 w-4" />
            Back to Gym Admins
          </Button>
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Onboard Gym Branch Administrator</h1>
        <p className="text-sm text-muted-foreground">
          Create credentials and assign gym branch ownership for a tenant.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UserPlus className="h-5 w-5 text-primary" />
            Admin Credentials
          </CardTitle>
          <CardDescription>
            Enter administrator details and email for dashboard invitation
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CreateAdminForm branches={branches} />
        </CardContent>
      </Card>
    </div>
  );
}
