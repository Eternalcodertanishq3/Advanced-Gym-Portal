import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Activity, Users, Clock, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { AttendanceInteractiveCharts } from "@/components/analytics/attendance-charts";

export const dynamic = "force-dynamic";

export default async function AdminAttendanceAnalyticsPage() {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")) {
    redirect("/login");
  }

  const tenantFilter = session.user.tenantId ? { tenantId: session.user.tenantId } : {};

  // 1. Fetch recent attendance logs scoped to tenant
  const attendances = await prisma.attendance.findMany({
    where: tenantFilter,
    take: 200,
    orderBy: { checkIn: "desc" },
    include: {
      member: {
        include: {
          user: { select: { firstName: true, lastName: true, avatar: true } },
          subscription: { include: { plan: true } },
        },
      },
    },
  });

  // 2. Compute real 24-hour turnstile footfall distribution
  const hourlyTrafficMap: { [hour: string]: number } = {
    "06:00": 0,
    "07:00": 0,
    "08:00": 0,
    "09:00": 0,
    "10:00": 0,
    "11:00": 0,
    "12:00": 0,
    "13:00": 0,
    "14:00": 0,
    "15:00": 0,
    "16:00": 0,
    "17:00": 0,
    "18:00": 0,
    "19:00": 0,
    "20:00": 0,
    "21:00": 0,
  };

  const weekdayCounts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

  attendances.forEach((att) => {
    const dt = new Date(att.checkIn);
    const hour = dt.getHours();
    const formattedHour = `${hour.toString().padStart(2, "0")}:00`;
    if (hourlyTrafficMap[formattedHour] !== undefined) {
      hourlyTrafficMap[formattedHour] += 1;
    }
    weekdayCounts[dt.getDay()] = (weekdayCounts[dt.getDay()] || 0) + 1;
  });

  const hourlyTraffic = Object.entries(hourlyTrafficMap).map(([hour, count]) => ({
    hour,
    count,
  }));

  const sortedPeak = [...hourlyTraffic].sort((a, b) => b.count - a.count);
  const peakWindowLabel =
    sortedPeak[0] && sortedPeak[0].count > 0 ? `${sortedPeak[0].hour}` : "No check-ins yet";

  const presentCount = attendances.filter((a) => a.status === "PRESENT").length;
  const presentRate =
    attendances.length > 0 ? `${Math.round((presentCount / attendances.length) * 100)}%` : "0%";

  const weeklyOrder = [
    { day: "Mon", idx: 1 },
    { day: "Tue", idx: 2 },
    { day: "Wed", idx: 3 },
    { day: "Thu", idx: 4 },
    { day: "Fri", idx: 5 },
    { day: "Sat", idx: 6 },
    { day: "Sun", idx: 0 },
  ];
  const weeklyTraffic = weeklyOrder.map(({ day, idx }) => ({
    day,
    count: weekdayCounts[idx] || 0,
  }));

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex items-center gap-3">
        <Link href="/admin/analytics">
          <Button variant="ghost" size="sm" className="gap-2">
            <ArrowLeft className="h-4 w-4" />
            Back to Analytics
          </Button>
        </Link>
      </div>

      <div>
        <h1 className="text-2xl font-bold tracking-tight">
          Footfall & Peak-Hour Attendance Analytics
        </h1>
        <p className="text-sm text-muted-foreground">
          Turnstile traffic flow, floor occupancy rates, and member gym visit patterns.
        </p>
      </div>

      {/* KPI Footfall Overview */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Check-Ins
            </CardTitle>
            <div className="text-2xl font-bold">{attendances.length}</div>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Peak Traffic Window
            </CardTitle>
            <div className="text-2xl font-bold text-primary">{peakWindowLabel}</div>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Turnstile Present Rate
            </CardTitle>
            <div className="text-2xl font-bold text-emerald-500">{presentRate}</div>
          </CardHeader>
        </Card>
      </div>

      {/* Interactive Recharts Attendance Visualizations */}
      <AttendanceInteractiveCharts hourlyTraffic={hourlyTraffic} weeklyTraffic={weeklyTraffic} />

      {/* Real-time Turnstile Stream */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Activity className="h-5 w-5 text-primary" />
            Live Turnstile Activity Roster ({attendances.length})
          </CardTitle>
          <CardDescription>
            Real-time turnstile entry logs with 60s double-scan cooldown
          </CardDescription>
        </CardHeader>
        <CardContent>
          {attendances.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No attendance records recorded yet.
            </p>
          ) : (
            <div className="divide-y">
              {attendances.map((att) => (
                <div key={att.id} className="flex items-center justify-between py-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {att.member?.user?.firstName} {att.member?.user?.lastName}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Check-in:{" "}
                      {new Date(att.checkIn).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      â€¢ Plan: {att.member?.subscription?.plan?.name || "Active Member"}
                    </p>
                  </div>
                  <Badge variant={att.status === "PRESENT" ? "default" : "secondary"}>
                    {att.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
