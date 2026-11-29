"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { useSession, signOut } from "next-auth/react";
import {
  Search,
  Bell,
  Menu,
  LogOut,
  Settings,
  User,
  ChevronDown,
  Sun,
  Moon,
  TrendingUp,
  CreditCard,
  Calendar,
  Dumbbell,
  QrCode,
  ClipboardList,
  Wrench,
  LayoutDashboard,
  Users,
  Clock,
  Crown,
  type LucideIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { cn, formatDate, getGreeting } from "@/lib/utils";
import { useAuthStore, useSidebarStore, useNotificationStore } from "@/stores/auth-store";
import { useRealtimeNotifications } from "@/hooks/use-realtime-notifications";
import { getRoleBadgeClass, getRoleLabel } from "@/lib/rbac";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import type { Role } from "@/lib/constants";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Athletic Clarity Topbar
// ═══════════════════════════════════════════════════════════════

interface TopbarProps {
  user: {
    id: string;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    name?: string | null;
    role: Role;
    status: string;
    avatar?: string | null;
    phone?: string | null;
    tenantId?: string | null;
  };
}

interface SearchShortcut {
  label: string;
  href: string;
  icon: LucideIcon;
}

const ROLE_SEARCH_SHORTCUTS: Record<Role, SearchShortcut[]> = {
  SUPER_ADMIN: [
    { label: "Dashboard", href: "/super-admin", icon: LayoutDashboard },
    { label: "Revenue Analytics", href: "/super-admin/revenue", icon: TrendingUp },
    { label: "Global Payments", href: "/super-admin/payments", icon: CreditCard },
    { label: "Branches", href: "/super-admin/branches", icon: Users },
    { label: "Settings", href: "/super-admin/settings", icon: Settings },
  ],
  ADMIN: [
    { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
    { label: "Members", href: "/admin/members", icon: Users },
    { label: "Payments", href: "/admin/payments", icon: CreditCard },
    { label: "Attendance", href: "/admin/attendance", icon: Calendar },
    { label: "Analytics", href: "/admin/analytics", icon: TrendingUp },
    { label: "Settings", href: "/admin/settings", icon: Settings },
  ],
  MANAGER: [
    { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
    { label: "Members", href: "/admin/members", icon: Users },
    { label: "Payments", href: "/admin/payments", icon: CreditCard },
    { label: "Attendance", href: "/admin/attendance", icon: Calendar },
    { label: "Analytics", href: "/admin/analytics", icon: TrendingUp },
  ],
  RECEPTIONIST: [
    { label: "Dashboard", href: "/receptionist", icon: LayoutDashboard },
    { label: "Check-In", href: "/receptionist/check-in", icon: QrCode },
    { label: "Members", href: "/receptionist/members", icon: Users },
    { label: "Payments", href: "/receptionist/payments", icon: CreditCard },
    { label: "Today's Schedule", href: "/receptionist/schedule", icon: Clock },
  ],
  TRAINER: [
    { label: "Dashboard", href: "/trainer", icon: LayoutDashboard },
    { label: "My Members", href: "/trainer/my-members", icon: Users },
    { label: "Workouts", href: "/trainer/workouts", icon: Dumbbell },
    { label: "My Schedule", href: "/trainer/schedule", icon: Calendar },
    { label: "Progress", href: "/trainer/progress", icon: TrendingUp },
  ],
  MEMBER: [
    { label: "Dashboard", href: "/member", icon: LayoutDashboard },
    { label: "Digital Card", href: "/member/digital-card", icon: QrCode },
    { label: "My Subscription", href: "/member/subscription", icon: Crown },
    { label: "Workout Plan", href: "/member/workout", icon: Dumbbell },
    { label: "Book Classes", href: "/member/classes", icon: Calendar },
    { label: "Billing & Payments", href: "/member/payments", icon: CreditCard },
  ],
  WORKER: [
    { label: "Dashboard", href: "/worker", icon: LayoutDashboard },
    { label: "My Tasks", href: "/worker/tasks", icon: ClipboardList },
    { label: "Equipment", href: "/worker/equipment", icon: Wrench },
  ],
};

function getRoleProfileLinks(role: Role): { profileHref?: string; settingsHref?: string } {
  switch (role) {
    case "SUPER_ADMIN":
      return { profileHref: "/super-admin/profile", settingsHref: "/super-admin/settings" };
    case "ADMIN":
      return { settingsHref: "/admin/settings" };
    case "MEMBER":
      return { profileHref: "/member/profile" };
    default:
      return {};
  }
}

export function Topbar({ user }: TopbarProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const { resolvedTheme, theme, setTheme } = useTheme();
  const { logout } = useAuthStore();
  const { collapsed, mobileOpen, toggleMobile } = useSidebarStore();
  const { notifications, unreadCount, markAsRead, markAllAsRead, setNotifications } =
    useNotificationStore();

  const tenantId = session?.user?.tenantId ?? user.tenantId ?? null;
  useRealtimeNotifications(user.id, tenantId);

  const [mounted, setMounted] = useState(false);
  const [greeting, setGreeting] = useState("Welcome");
  const [currentDate, setCurrentDate] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    setMounted(true);
    setGreeting(getGreeting());
    setCurrentDate(formatDate(new Date(), "EEEE, dd MMM yyyy"));

    async function loadNotifications() {
      if (!user.id) return;
      try {
        const { getNotifications } = await import("@/actions/shared/notification-actions");
        const res = await getNotifications(user.id);
        if (res.success && res.data) {
          setNotifications(
            res.data.map((notif) => ({
              id: notif.id,
              title: notif.title,
              body: notif.body,
              type: notif.type,
              isRead: notif.isRead,
              createdAt:
                notif.createdAt instanceof Date
                  ? notif.createdAt.toISOString()
                  : String(notif.createdAt),
            })),
          );
        }
      } catch (err) {
        console.error("Failed to load initial notifications:", err);
      }
    }

    loadNotifications();
  }, [user.id, setNotifications]);

  // Global Cmd+K / Ctrl+K shortcut and Escape dismissal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setNotifOpen(false);
        setUserMenuOpen(false);
        setSearchOpen(false);
        setCommandOpen((open) => !open);
      } else if (e.key === "Escape") {
        setNotifOpen(false);
        setUserMenuOpen(false);
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const role = (user?.role ?? "MEMBER") as Role;
  const roleShortcuts = useMemo(
    () => ROLE_SEARCH_SHORTCUTS[role] ?? ROLE_SEARCH_SHORTCUTS.MEMBER,
    [role],
  );
  const searchSuggestions = useMemo(
    () =>
      roleShortcuts.filter((item) => item.label.toLowerCase().includes(searchQuery.toLowerCase())),
    [roleShortcuts, searchQuery],
  );
  const { profileHref, settingsHref } = getRoleProfileLinks(role);

  const handleMarkAsRead = async (id: string) => {
    markAsRead(id);
    try {
      const { markAsRead: markAsReadServer } =
        await import("@/actions/shared/notification-actions");
      await markAsReadServer(id);
    } catch (err) {
      console.error("Failed to mark notification as read:", err);
    }
  };

  const handleMarkAllAsRead = async () => {
    const unreadIds = notifications.filter((n) => !n.isRead).map((n) => n.id);
    markAllAsRead();
    if (unreadIds.length === 0) return;

    try {
      const mod = await import("@/actions/shared/notification-actions");
      if ("markAllAsRead" in mod && typeof (mod as any).markAllAsRead === "function") {
        await (mod as any).markAllAsRead();
      } else {
        await Promise.allSettled(unreadIds.map((id) => mod.markAsRead(id)));
      }
    } catch (err) {
      console.error("Failed to mark all notifications as read:", err);
    }
  };

  const handleLogout = async () => {
    try {
      window.localStorage.removeItem("gf_remembered_email");
      window.localStorage.removeItem("members-search-presets");
      window.localStorage.removeItem("gymflow-currency");
    } catch {
      // Ignore storage cleanup errors
    }
    logout();
    await signOut({ callbackUrl: "/login" });
  };

  const currentTheme = resolvedTheme ?? theme ?? "light";

  return (
    <>
      <header
        className={cn(
          "fixed left-0 right-0 top-0 z-30 h-16 border-b border-white/40 bg-white/80 shadow-sm backdrop-blur-xl transition-[left] duration-300 ease-in-out dark:border-white/[0.08] dark:bg-[#1A1D27]/70",
          mounted && collapsed ? "lg:left-20" : "lg:left-[260px]",
        )}
      >
        <div className="flex h-full items-center justify-between gap-4 px-4 lg:px-8">
          {/* Left: Mobile Sidebar Toggle & Greeting */}
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={toggleMobile}
              aria-label="Toggle Menu"
              aria-expanded={mobileOpen}
              className="-ml-2 rounded-lg p-2 text-txt-secondary transition-colors hover:bg-surface-elevated lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="hidden min-w-0 md:block">
              <p className="truncate text-sm font-medium text-txt-secondary">
                {greeting},{" "}
                <span className="font-bold text-brand-orange">
                  {user.firstName || user.name || "Member"}
                </span>
              </p>
              <p className="min-h-[1rem] text-xs text-txt-tertiary">{currentDate}</p>
            </div>
          </div>

          {/* Center: Global Search */}
          <div className="hidden max-w-[380px] flex-1 sm:block">
            <div className="group relative">
              <Search
                className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-txt-tertiary transition-colors group-focus-within:text-brand-orange"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search navigation"
                placeholder="Search pages..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                onFocus={() => setSearchOpen(true)}
                className="h-10 w-full rounded-full border border-surface-border-hover bg-surface-sunken pl-10 pr-16 text-sm text-foreground outline-none transition-colors placeholder:text-txt-tertiary focus:border-brand-orange/50 focus:bg-surface-card focus:ring-2 focus:ring-brand-orange/15"
              />
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                aria-label="Open quick command palette"
                className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1 font-mono text-[10px] text-txt-tertiary opacity-70 transition-opacity hover:opacity-100"
              >
                <kbd className="rounded border border-surface-border bg-surface-elevated px-1.5 py-0.5 shadow-sm">
                  ⌘
                </kbd>
                <kbd className="rounded border border-surface-border bg-surface-elevated px-1.5 py-0.5 shadow-sm">
                  K
                </kbd>
              </button>

              {/* Search Dropdown */}
              <AnimatePresence>
                {searchOpen && searchQuery && (
                  <motion.div
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    className="surface-card-static absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-xl shadow-card-hover"
                  >
                    {searchSuggestions.length > 0 ? (
                      <div className="p-2">
                        <p className="label-text px-3 py-2">Quick Links</p>
                        {searchSuggestions.map((item) => (
                          <Link
                            key={item.href}
                            href={item.href as never}
                            onClick={() => {
                              setSearchOpen(false);
                              setSearchQuery("");
                            }}
                            className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-txt-secondary transition-colors hover:bg-surface-elevated hover:text-foreground"
                          >
                            <item.icon className="h-4 w-4 text-brand-orange" aria-hidden="true" />
                            <span className="text-sm font-medium">{item.label}</span>
                          </Link>
                        ))}
                      </div>
                    ) : (
                      <div className="p-6 text-center text-sm text-txt-tertiary">
                        No results found for &ldquo;{searchQuery}&rdquo;
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Right: Actions */}
          <div className="flex items-center gap-1 sm:gap-2">
            {/* Search Toggle (Mobile) */}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Search"
              title="Search (⌘K)"
              className="rounded-full p-2 text-txt-secondary transition-colors hover:bg-surface-elevated sm:hidden"
            >
              <Search className="h-5 w-5" aria-hidden="true" />
            </button>

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={() => setTheme(currentTheme === "dark" ? "light" : "dark")}
              aria-label="Toggle Theme"
              className="rounded-full p-2 text-txt-secondary transition-colors hover:bg-surface-elevated hover:text-brand-orange"
            >
              <Sun className="hidden h-5 w-5 text-brand-orange dark:block" aria-hidden="true" />
              <Moon className="h-5 w-5 dark:hidden" aria-hidden="true" />
            </button>

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setUserMenuOpen(false);
                  setNotifOpen((prev) => !prev);
                }}
                aria-label="View Notifications"
                aria-expanded={notifOpen}
                aria-haspopup="menu"
                className="relative rounded-full p-2 text-txt-secondary transition-colors hover:bg-surface-elevated hover:text-brand-orange"
              >
                <Bell className="h-5 w-5" aria-hidden="true" />
                {unreadCount > 0 && (
                  <span
                    aria-label={`${unreadCount} unread notifications`}
                    className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full border-2 border-surface-card bg-brand-orange"
                  />
                )}
              </button>

              {/* Notification Dropdown */}
              <AnimatePresence>
                {notifOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setNotifOpen(false)}
                      aria-hidden="true"
                    />
                    <motion.div
                      initial={{ opacity: 0, y: -8, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -8, scale: 0.97 }}
                      className="surface-card-static fixed inset-x-4 top-[4.25rem] z-50 overflow-hidden rounded-xl shadow-card-hover sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80"
                    >
                      <div className="flex items-center justify-between border-b border-surface-border bg-surface-elevated/50 p-4">
                        <h3 className="text-sm font-bold text-foreground">Notifications</h3>
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllAsRead}
                            className="text-xs font-medium text-brand-orange hover:text-brand-orange-hover"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-80 overflow-y-auto">
                        {notifications.length === 0 ? (
                          <div className="p-8 text-center">
                            <Bell
                              className="mx-auto mb-3 h-8 w-8 text-txt-tertiary opacity-50"
                              aria-hidden="true"
                            />
                            <p className="text-sm font-medium text-txt-secondary">
                              You&apos;re all caught up!
                            </p>
                            <p className="mt-1 text-xs text-txt-tertiary">No new notifications</p>
                          </div>
                        ) : (
                          notifications.slice(0, 10).map((notif) => (
                            <button
                              key={notif.id}
                              type="button"
                              onClick={() => handleMarkAsRead(notif.id)}
                              className={cn(
                                "w-full border-b border-surface-border p-4 text-left transition-colors hover:bg-surface-elevated",
                                !notif.isRead && "bg-brand-orange-soft/30 dark:bg-brand-orange/5",
                              )}
                            >
                              <div className="flex gap-3">
                                <div className="mt-1.5 shrink-0">
                                  {!notif.isRead && (
                                    <span className="block h-2 w-2 rounded-full bg-brand-orange" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p
                                    className={cn(
                                      "truncate text-sm text-foreground",
                                      !notif.isRead ? "font-semibold" : "font-medium",
                                    )}
                                  >
                                    {notif.title}
                                  </p>
                                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-txt-secondary">
                                    {notif.body}
                                  </p>
                                  <p className="mt-2 text-[10px] font-medium text-txt-tertiary">
                                    {formatDate(notif.createdAt, "dd MMM, hh:mm a")}
                                  </p>
                                </div>
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>

            <div className="mx-1 hidden h-6 w-[1px] bg-surface-border sm:block" />

            {/* User Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  setUserMenuOpen((prev) => !prev);
                }}
                aria-label="User Menu"
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                className="flex items-center gap-2 rounded-full py-1.5 pl-2 pr-2 transition-colors hover:bg-surface-elevated"
              >
                <div
                  className={cn(
                    "flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-white shadow-sm",
                    getRoleBadgeClass(role),
                  )}
                >
                  {(user.firstName?.[0] || user.name?.[0] || "A").toUpperCase()}
                  {(user.lastName?.[0] || user.name?.[1] || "").toUpperCase()}
                </div>
                <ChevronDown
                  className="hidden h-4 w-4 text-txt-tertiary sm:block"
                  aria-hidden="true"
                />
              </button>

              {/* User Dropdown */}
              <AnimatePresence>
                {userMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setUserMenuOpen(false)}
                      aria-hidden="true"
                    />
                    <motion.div
                      initial={{ opacity: 0, y: -8, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -8, scale: 0.97 }}
                      className="surface-card-static absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl shadow-card-hover"
                    >
                      <div className="border-b border-surface-border bg-surface-elevated/50 p-4">
                        <p className="truncate text-sm font-bold text-foreground">
                          {user.name || `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim()}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-txt-secondary">{user.email}</p>
                        <div className="mt-2 inline-flex items-center rounded border border-surface-border bg-surface-sunken px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-txt-secondary">
                          {getRoleLabel(role)}
                        </div>
                      </div>
                      <div className="space-y-0.5 p-2">
                        {profileHref && (
                          <Link
                            href={profileHref as never}
                            onClick={() => setUserMenuOpen(false)}
                            className="flex items-center gap-3 rounded-lg px-3 py-2 text-txt-secondary transition-colors hover:bg-surface-elevated hover:text-foreground"
                          >
                            <User className="h-4 w-4" aria-hidden="true" />
                            <span className="text-sm font-medium">My Profile</span>
                          </Link>
                        )}
                        {settingsHref && (
                          <Link
                            href={settingsHref as never}
                            onClick={() => setUserMenuOpen(false)}
                            className="flex items-center gap-3 rounded-lg px-3 py-2 text-txt-secondary transition-colors hover:bg-surface-elevated hover:text-foreground"
                          >
                            <Settings className="h-4 w-4" aria-hidden="true" />
                            <span className="text-sm font-medium">Account Settings</span>
                          </Link>
                        )}
                        {(profileHref || settingsHref) && (
                          <div className="my-1 border-t border-surface-border" />
                        )}
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-txt-secondary transition-colors hover:bg-danger-soft hover:text-danger dark:hover:bg-danger/15"
                        >
                          <LogOut className="h-4 w-4" aria-hidden="true" />
                          <span className="text-sm font-medium">Log out</span>
                        </button>
                      </div>
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </header>

      {/* Click outside to close search */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-20"
          onClick={() => setSearchOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Command Palette Dialog (Cmd/Ctrl+K + Mobile Search) */}
      <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
        <CommandInput placeholder="Jump to page..." />
        <CommandList>
          <CommandEmpty>No matching pages found.</CommandEmpty>
          <CommandGroup heading={`${getRoleLabel(role)} Navigation`}>
            {roleShortcuts.map((item) => (
              <CommandItem
                key={item.href}
                value={item.label}
                onSelect={() => {
                  setCommandOpen(false);
                  router.push(item.href as never);
                }}
              >
                <item.icon className="mr-2 h-4 w-4 text-brand-orange" aria-hidden="true" />
                <span>{item.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}
