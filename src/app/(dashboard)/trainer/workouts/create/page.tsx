import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dumbbell, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { CreateWorkoutForm } from "./components/create-workout-form";

export const dynamic = "force-dynamic";

export default async function TrainerCreateWorkoutPage() {
  const session = await auth();
  if (
    !session?.user ||
    (session.user.role !== "TRAINER" &&
      session.user.role !== "ADMIN" &&
      session.user.role !== "SUPER_ADMIN")
  ) {
    redirect("/login");
  }

  const tenantFilter = session.user.tenantId ? { tenantId: session.user.tenantId } : {};
  const trainer =
    session.user.role === "TRAINER"
      ? await prisma.trainer.findUnique({
          where: { userId: session.user.id },
          select: { id: true },
        })
      : null;

  const rawMembers = await prisma.member.findMany({
    where: {
      ...tenantFilter,
      deletedAt: null,
      status: "ACTIVE",
      ...(trainer ? { trainerId: trainer.id } : {}),
    },
    take: 100,
    include: {
      user: { select: { firstName: true, lastName: true } },
    },
    orderBy: { joinDate: "desc" },
  });

  const members = rawMembers.map((m) => ({
    id: m.id,
    name: `${m.user.firstName} ${m.user.lastName}`.trim(),
  }));

  return (
    <div className="flex max-w-4xl flex-col gap-6 p-6">
      <div>
        <Link href="/trainer/workouts">
          <Button variant="ghost" size="sm" className="mb-2 gap-2">
            <ArrowLeft className="h-4 w-4" />
            Back to Workouts
          </Button>
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Create Custom Workout Plan</h1>
        <p className="text-sm text-muted-foreground">
          Build structured multi-day splits (e.g. Push/Pull/Legs) with target sets and reps.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Dumbbell className="h-5 w-5 text-primary" />
            Workout Plan Metadata
          </CardTitle>
          <CardDescription>Enter plan details and target training frequency</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateWorkoutForm members={members} />
        </CardContent>
      </Card>
    </div>
  );
}
