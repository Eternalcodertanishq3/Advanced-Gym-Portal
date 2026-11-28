"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface StatusBadgeProps {
  status: string;
  className?: string;
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  const s = status.toUpperCase();

  const config: Record<string, { label: string; className: string }> = {
    ACTIVE: {
      label: "Active",
      className: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
    },
    INACTIVE: {
      label: "Inactive",
      className: "bg-muted text-muted-foreground border-border",
    },
    SUSPENDED: {
      label: "Suspended",
      className: "bg-red-500/15 text-red-700 border-red-500/30 dark:text-red-300",
    },
    PENDING: {
      label: "Pending",
      className: "bg-brand-orange/15 text-brand-orange border-brand-orange/30 dark:text-orange-300",
    },
    EXPIRED: {
      label: "Expired",
      className: "bg-red-500/15 text-red-700 border-red-500/30 dark:text-red-300",
    },
    FROZEN: {
      label: "Frozen",
      className: "bg-blue-500/15 text-blue-700 border-blue-500/30 dark:text-blue-300",
    },
    PRESENT: {
      label: "Present",
      className: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
    },
    ABSENT: {
      label: "Absent",
      className: "bg-red-500/15 text-red-700 border-red-500/30 dark:text-red-300",
    },
    COMPLETED: {
      label: "Completed",
      className: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
    },
    FAILED: {
      label: "Failed",
      className: "bg-red-500/15 text-red-700 border-red-500/30 dark:text-red-300",
    },
  };

  const current = config[s] || {
    label: status,
    className: "bg-muted text-muted-foreground border-border",
  };

  return (
    <Badge
      variant="outline"
      className={cn("px-2.5 py-0.5 font-medium shadow-none", current.className, className)}
    >
      {current.label}
    </Badge>
  );
}
