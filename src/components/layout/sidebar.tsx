"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { motion, AnimatePresence } from "framer-motion";
import {
  LayoutDashboard,
  Users,
  Dumbbell,
  Calendar,
  CreditCard,
  BarChart3,
  Settings,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Crown,
  Shield,
  UserCheck,
  ClipboardList,
  Package,
  Wrench,
  Bell,
  FileText,
  Sparkles,
  Award,
  MessageSquare,
  Utensils,
  TrendingUp,
  Clock,
  QrCode,
  Camera,
  Target,
  Flame,
  Trophy,
  Gift,
  Share2,
  Droplets,
  Pill,
  BookOpen,
  Briefcase,
  UserCog,
  Building2,
  Database,
  History,
  Eye,
  X,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuthStore, useSidebarStore } from "@/stores/auth-store";
import { getRoleBadgeClass, getRoleLabel } from "@/lib/rbac";
import type { Role } from "@/lib/constants";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Athletic Clarity Sidebar
// ═══════════════════════════════════════════════════════════════

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  requiredRole?: Role[];
  badge?: string;
  requiredFeature?: string;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

const navSections: Record<Role, NavSection[]> = {
  SUPER_ADMIN: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/super-admin", icon: LayoutDashboard },
        { label: "Revenue Analytics", href: "/super-admin/revenue", icon: TrendingUp },
        { label: "Audit Logs", href: "/super-admin/audit-logs", icon: History },
      ],
    },
    {
      title: "Global Oversight",
      items: [
        { label: "Global Payments", href: "/super-admin/payments", icon: CreditCard },
        { label: "Global Members", href: "/admin/members", icon: Users },
        { label: "Global Attendance", href: "/admin/attendance", icon: Clock },
        { label: "Global Classes", href: "/admin/classes", icon: Calendar },
        { label: "Global Inventory", href: "/admin/inventory", icon: Package },
        { label: "Global Equipment", href: "/admin/equipment", icon: Wrench },
        { label: "All Staff", href: "/admin/staff", icon: Briefcase },
      ],
    },
    {
      title: "Management",
      items: [
        { label: "Admins", href: "/super-admin/admins", icon: Shield },
        { label: "System Config", href: "/super-admin/system-config", icon: Settings },
        { label: "Member Feedback", href: "/super-admin/testimonials", icon: MessageSquare },
        { label: "Subscription Plans", href: "/super-admin/subscription-plans", icon: Crown },
        { label: "Branches", href: "/super-admin/branches", icon: Building2 },
      ],
    },
    {
      title: "Data",
      items: [{ label: "Backups", href: "/super-admin/backups", icon: Database }],
    },
  ],

  ADMIN: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
        { label: "Analytics", href: "/admin/analytics", icon: BarChart3 },
        { label: "Live Occupancy", href: "/admin/attendance/live", icon: Eye },
      ],
    },
    {
      title: "People",
      items: [
        { label: "Members", href: "/admin/members", icon: Users },
        { label: "Trainers", href: "/admin/trainers", icon: Dumbbell },
        { label: "Receptionists", href: "/admin/receptionists", icon: UserCheck },
        { label: "Staff", href: "/admin/staff", icon: Briefcase },
      ],
    },
    {
      title: "Operations",
      items: [
        { label: "Payments", href: "/admin/payments", icon: CreditCard },
        { label: "Attendance", href: "/admin/attendance", icon: Clock },
        { label: "Classes", href: "/admin/classes", icon: Calendar },
        { label: "Equipment", href: "/admin/equipment", icon: Wrench },
      ],
    },
    {
      title: "Business",
      items: [
        { label: "Inventory", href: "/admin/inventory", icon: Package },
        { label: "Notifications", href: "/admin/notifications", icon: Bell },
        { label: "Documents", href: "/admin/documents", icon: FileText },
      ],
    },
  ],

  MANAGER: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
        { label: "Analytics", href: "/admin/analytics", icon: BarChart3 },
      ],
    },
    {
      title: "People",
      items: [{ label: "Members", href: "/admin/members", icon: Users }],
    },
    {
      title: "Operations",
      items: [
        { label: "Payments", href: "/admin/payments", icon: CreditCard },
        { label: "Attendance", href: "/admin/attendance", icon: Clock },
        { label: "Classes", href: "/admin/classes", icon: Calendar },
      ],
    },
  ],

  RECEPTIONIST: [
    {
      title: "Quick Actions",
      items: [
        { label: "Dashboard", href: "/receptionist", icon: LayoutDashboard },
        { label: "Check-In", href: "/receptionist/check-in", icon: QrCode },
        { label: "Walk-In", href: "/receptionist/walk-in", icon: UserCheck },
      ],
    },
    {
      title: "Management",
      items: [
        { label: "Members", href: "/receptionist/members", icon: Users },
        { label: "Payments", href: "/receptionist/payments", icon: CreditCard },
        { label: "Today's Schedule", href: "/receptionist/schedule", icon: Clock },
        { label: "Visitor Pass", href: "/receptionist/visitor-pass", icon: Gift },
      ],
    },
  ],

  TRAINER: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/trainer", icon: LayoutDashboard },
        { label: "My Members", href: "/trainer/my-members", icon: Users },
        { label: "My Schedule", href: "/trainer/schedule", icon: Calendar },
      ],
    },
    {
      title: "Training",
      items: [
        { label: "Workouts", href: "/trainer/workouts", icon: Dumbbell },
        { label: "Diet Plans", href: "/trainer/diet", icon: Utensils },
        { label: "PT Sessions", href: "/trainer/sessions", icon: Clock },
        { label: "Progress", href: "/trainer/progress", icon: TrendingUp },
      ],
    },
  ],

  MEMBER: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/member", icon: LayoutDashboard },
        {
          label: "Digital Card",
          href: "/member/digital-card",
          icon: QrCode,
          requiredFeature: "gym_access",
        },
        { label: "My Subscription", href: "/member/subscription", icon: Crown },
      ],
    },
    {
      title: "Fitness",
      items: [
        {
          label: "Workout Plan",
          href: "/member/workout",
          icon: Dumbbell,
          requiredFeature: "gym_access",
        },
        { label: "Diet Plan", href: "/member/diet", icon: Utensils, requiredFeature: "diet_plan" },
        {
          label: "Progress",
          href: "/member/progress",
          icon: TrendingUp,
          requiredFeature: "gym_access",
        },
        {
          label: "Progress Photos",
          href: "/member/progress?tab=photos",
          icon: Camera,
          requiredFeature: "mobile_app",
        },
        {
          label: "Goals",
          href: "/member/progress?tab=goals",
          icon: Target,
          requiredFeature: "gym_access",
        },
      ],
    },
    {
      title: "Activities",
      items: [
        {
          label: "Book Classes",
          href: "/member/classes",
          icon: Calendar,
          requiredFeature: "group_classes",
        },
        {
          label: "My Bookings",
          href: "/member/classes/my-bookings",
          icon: BookOpen,
          requiredFeature: "group_classes",
        },
        {
          label: "My Trainer",
          href: "/member/trainer",
          icon: UserCog,
          requiredFeature: "pt_sessions",
        },
      ],
    },
    {
      title: "Gamification",
      items: [
        {
          label: "Achievements",
          href: "/member/achievements",
          icon: Award,
          requiredFeature: "mobile_app",
        },
        {
          label: "Leaderboard",
          href: "/member/leaderboard",
          icon: Trophy,
          requiredFeature: "mobile_app",
        },
        {
          label: "Challenges",
          href: "/member/challenges",
          icon: Flame,
          requiredFeature: "mobile_app",
        },
      ],
    },
    {
      title: "Wellness",
      items: [
        {
          label: "Nutrition Log",
          href: "/member/nutrition",
          icon: Droplets,
          requiredFeature: "diet_plan",
        },
        {
          label: "Supplements",
          href: "/member/nutrition/supplements",
          icon: Pill,
          requiredFeature: "diet_plan",
        },
        {
          label: "Messages",
          href: "/member/messages",
          icon: MessageSquare,
          requiredFeature: "mobile_app",
        },
      ],
    },
    {
      title: "Account",
      items: [
        { label: "Attendance", href: "/member/attendance", icon: Clock },
        { label: "Billing & Payments", href: "/member/payments", icon: CreditCard },
        {
          label: "Refer & Earn",
          href: "/member/refer",
          icon: Share2,
          requiredFeature: "mobile_app",
        },
        { label: "Profile", href: "/member/profile", icon: UserCog },
      ],
    },
  ],

  WORKER: [
    {
      title: "Overview",
      items: [
        { label: "Dashboard", href: "/worker", icon: LayoutDashboard },
        { label: "My Tasks", href: "/worker/tasks", icon: ClipboardList },
      ],
    },
    {
      title: "Operations",
      items: [
        { label: "Equipment", href: "/worker/equipment", icon: Wrench },
        { label: "Cleaning", href: "/worker/cleaning", icon: Sparkles },
      ],
    },
  ],
};

interface SidebarProps {
  user: {
    id: string;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    name?: string | null;
    role: Role;
    status: string;
    avatar?: string | null;
  };
  allowedFeatures?: string[];
  tenantName?: string;
}

export function Sidebar({ user, allowedFeatures = [], tenantName = "GymFlow SaaS" }: SidebarProps) {
  const { collapsed, mobileOpen, toggleCollapsed, setMobileOpen } = useSidebarStore();
  const { logout } = useAuthStore();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen, setMobileOpen]);

  const isCollapsed = mounted && collapsed;
  const role = (user?.role ?? "MEMBER") as Role;
  const sections = React.useMemo(() => {
    const rawSections = navSections[role] ?? navSections.MEMBER;

    if (role === "MEMBER") {
      return rawSections
        .map((section) => ({
          ...section,
          items: section.items.filter((item) => {
            if (!item.requiredFeature) return true;
            return allowedFeatures.includes(item.requiredFeature);
          }),
        }))
        .filter((section) => section.items.length > 0);
    }

    return rawSections;
  }, [role, allowedFeatures]);

  return (
    <>
      {/* Mobile Overlay */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <aside
        aria-label="Primary Sidebar"
        className={cn(
          "fixed left-0 top-0 z-40 flex h-screen w-[260px] flex-col",
          "border-r border-white/10 bg-brand-navy/90 shadow-[4px_0_24px_rgba(0,0,0,0.2)] backdrop-blur-2xl",
          "transition-[transform,width] duration-300 ease-in-out",
          isCollapsed ? "lg:w-20" : "lg:w-[260px]",
          mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
        )}
      >
        {/* Logo Area */}
        <div className="group flex h-16 shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-orange shadow-lg shadow-brand-orange/20 transition-transform duration-300 group-hover:scale-105">
              <span className="font-display text-xl font-bold tracking-tight text-white">
                {tenantName.charAt(0).toUpperCase()}
              </span>
            </div>
            <div
              className={cn(
                "min-w-0 overflow-hidden whitespace-nowrap transition-opacity duration-200",
                isCollapsed ? "lg:hidden" : "block",
              )}
            >
              <h1 className="truncate font-display text-lg font-bold leading-tight tracking-tight text-white">
                {tenantName}
              </h1>
              <p className="mt-0.5 truncate text-[10px] font-bold uppercase tracking-[0.2em] text-white/70">
                {getRoleLabel(role)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close Navigation Menu"
            className="rounded-lg p-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation */}
        <nav
          aria-label="Sidebar Navigation"
          className="scrollbar-thin flex-1 space-y-6 overflow-y-auto px-3 py-4"
        >
          {sections.map((section) => (
            <div key={section.title}>
              <h3
                className={cn(
                  "mb-2 truncate px-3 text-[10px] font-bold uppercase tracking-widest text-white/60",
                  isCollapsed ? "lg:hidden" : "block",
                )}
              >
                {section.title}
              </h3>
              <div className="space-y-1">
                {section.items.map((item) => {
                  const basePath = item.href.split("?")[0];
                  const isActive = pathname === basePath || pathname.startsWith(`${basePath}/`);
                  const Icon = item.icon;

                  return (
                    <Link
                      key={item.href}
                      href={item.href as never}
                      aria-current={isActive ? "page" : undefined}
                      title={isCollapsed ? item.label : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        "group relative flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors duration-150",
                        isCollapsed ? "lg:justify-center lg:px-2" : "",
                        isActive
                          ? "sidebar-item-active"
                          : "text-white/75 hover:bg-white/10 hover:text-white",
                      )}
                    >
                      <Icon
                        aria-hidden="true"
                        className={cn(
                          "h-5 w-5 shrink-0 transition-colors",
                          isActive ? "text-white" : "text-white/60 group-hover:text-white",
                        )}
                      />
                      <span
                        className={cn(
                          "truncate whitespace-nowrap text-sm font-medium",
                          isCollapsed ? "lg:hidden" : "block",
                          isActive ? "font-semibold text-white" : "",
                        )}
                      >
                        {item.label}
                      </span>
                      {item.badge && (
                        <span
                          className={cn(
                            "ml-auto rounded-full bg-brand-orange px-1.5 py-0.5 text-[10px] text-white",
                            isCollapsed ? "lg:hidden" : "inline-block",
                          )}
                        >
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* User Profile */}
        <div className="border-t border-white/10 p-3">
          <div
            className={cn(
              "flex h-[52px] items-center gap-3 rounded-xl border border-white/5 bg-black/20 p-2",
              isCollapsed ? "lg:justify-center" : "",
            )}
          >
            <div
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold text-white",
                getRoleBadgeClass(role),
              )}
            >
              {user?.firstName?.[0]}
              {user?.lastName?.[0]}
            </div>
            <div
              className={cn(
                "min-w-0 flex-1 overflow-hidden whitespace-nowrap",
                isCollapsed ? "lg:hidden" : "block",
              )}
            >
              <p className="truncate text-sm font-medium text-white">
                {user?.firstName} {user?.lastName}
              </p>
              <p className="truncate text-[10px] text-white/70">{user?.email}</p>
            </div>
          </div>

          {/* Logout */}
          <button
            type="button"
            onClick={() => {
              logout();
              signOut({ callbackUrl: "/login" });
            }}
            aria-label="Logout"
            title={isCollapsed ? "Logout" : undefined}
            className={cn(
              "mt-2 flex w-full items-center gap-3 rounded-lg px-3 py-2.5",
              "text-white/70 transition-colors duration-150 hover:bg-danger/15 hover:text-red-300",
              isCollapsed ? "lg:justify-center" : "",
            )}
          >
            <LogOut className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span
              className={cn(
                "whitespace-nowrap text-sm font-medium",
                isCollapsed ? "lg:hidden" : "block",
              )}
            >
              Logout
            </span>
          </button>
        </div>

        {/* Collapse Toggle (Desktop only) */}
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={isCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
          aria-expanded={!isCollapsed}
          className="absolute -right-3 top-20 hidden h-6 w-6 items-center justify-center rounded-full bg-brand-orange text-white shadow-lg shadow-brand-orange/30 transition-transform hover:scale-110 lg:flex"
        >
          {isCollapsed ? (
            <ChevronRight className="ml-0.5 h-4 w-4" aria-hidden="true" />
          ) : (
            <ChevronLeft className="mr-0.5 h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </aside>
    </>
  );
}
