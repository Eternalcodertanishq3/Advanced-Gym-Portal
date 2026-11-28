import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TrendingUp, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { RevenueInteractiveCharts } from "@/components/analytics/revenue-charts";

export const dynamic = "force-dynamic";

export default async function AdminRevenueAnalyticsPage() {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN")) {
    redirect("/login");
  }

  const tenantFilter = session.user.tenantId ? { tenantId: session.user.tenantId } : {};

  // 1. Fetch real completed payments and POS sales scoped to tenant
  const [payments, sales] = await Promise.all([
    prisma.payment.findMany({
      where: { ...tenantFilter, status: "COMPLETED" },
      take: 200,
      orderBy: { createdAt: "desc" },
      include: {
        member: { include: { user: { select: { firstName: true, lastName: true } } } },
      },
    }),
    prisma.sale.findMany({
      where: tenantFilter,
      take: 200,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const totalSubscriptionRevenue = payments.reduce((acc, p) => acc + Number(p.total), 0);
  const totalRetailRevenue = sales.reduce((acc, s) => acc + Number(s.total), 0);
  const grossRevenue = totalSubscriptionRevenue + totalRetailRevenue;

  // 2. Real 6-month monthly revenue aggregation
  const now = new Date();
  const monthlyRevenue = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
    const monthLabel = d.toLocaleDateString("en-US", { month: "short" });
    const subSum = Math.round(
      payments
        .filter((p) => {
          const dt = new Date(p.createdAt);
          return dt.getFullYear() === d.getFullYear() && dt.getMonth() === d.getMonth();
        })
        .reduce((acc, p) => acc + Number(p.total), 0),
    );
    const retailSum = Math.round(
      sales
        .filter((s) => {
          const dt = new Date(s.createdAt);
          return dt.getFullYear() === d.getFullYear() && dt.getMonth() === d.getMonth();
        })
        .reduce((acc, s) => acc + Number(s.total), 0),
    );
    return {
      month: monthLabel,
      subscriptions: subSum,
      retail: retailSum,
      total: subSum + retailSum,
    };
  });

  const methodDistribution = [
    { name: "Online Cards / UPI", value: Math.round(totalSubscriptionRevenue) },
    { name: "Counter Cash / POS", value: Math.round(totalRetailRevenue) },
  ];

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
        <h1 className="text-2xl font-bold tracking-tight">Revenue & Financial Analytics</h1>
        <p className="text-sm text-muted-foreground">
          Gross revenue trends, subscription ARR, POS retail sales, and collection channels.
        </p>
      </div>

      {/* KPI Financial Overview */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Gross Realized Revenue
            </CardTitle>
            <div className="text-2xl font-bold text-emerald-500">
              â‚¹{grossRevenue.toLocaleString("en-IN")}
            </div>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Processed Invoices & Receipts
            </CardTitle>
            <div className="text-2xl font-bold">{payments.length + sales.length}</div>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Average Order Value (AOV)
            </CardTitle>
            <div className="text-2xl font-bold">
              â‚¹
              {payments.length + sales.length > 0
                ? Math.round(grossRevenue / (payments.length + sales.length)).toLocaleString(
                    "en-IN",
                  )
                : 0}
            </div>
          </CardHeader>
        </Card>
      </div>

      {/* Interactive Recharts Revenue Visualizations */}
      <RevenueInteractiveCharts
        monthlyRevenue={monthlyRevenue}
        methodDistribution={methodDistribution}
      />

      {/* Recent Transactions Stream */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <TrendingUp className="h-5 w-5 text-emerald-500" />
            Recent Revenue Transactions ({payments.length})
          </CardTitle>
          <CardDescription>
            Processed payments from membership renewals and counter POS registers
          </CardDescription>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No recent payments found.
            </p>
          ) : (
            <div className="divide-y">
              {payments.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-3">
                  <div>
                    <p className="text-sm font-semibold">
                      {p.member?.user
                        ? `${p.member.user.firstName} ${p.member.user.lastName}`
                        : "Counter Checkout"}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {new Date(p.createdAt).toLocaleDateString()} â€¢ Method: {p.method} â€¢
                      Receipt #{p.receiptNo || p.id.slice(-6).toUpperCase()}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-emerald-500">
                      +â‚¹{Number(p.total).toLocaleString("en-IN")}
                    </p>
                    <Badge variant="outline" className="text-[10px]">
                      {p.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
