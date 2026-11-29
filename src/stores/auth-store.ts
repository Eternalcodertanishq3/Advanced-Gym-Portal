import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Role } from "@/lib/constants";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Auth Store (Single Responsibility)
// ═══════════════════════════════════════════════════════════════

interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  name: string;
  role: Role;
  status: string;
  avatar?: string | null;
  phone?: string | null;
}

interface AuthState {
  // State
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  persistedAt: number | null;

  // Actions
  setUser: (user: AuthUser | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  login: (user: AuthUser) => void;
  logout: () => void;
  updateUser: (updates: Partial<AuthUser>) => void;
  clearError: () => void;
}

const AUTH_STORE_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      // Initial state
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      persistedAt: null,

      // Actions
      setUser: (user) =>
        set({
          user,
          isAuthenticated: !!user,
          persistedAt: user ? Date.now() : null,
          error: null,
        }),

      setLoading: (isLoading) => set({ isLoading }),

      setError: (error) => set({ error, isLoading: false }),

      login: (user) =>
        set({
          user,
          isAuthenticated: true,
          persistedAt: Date.now(),
          isLoading: false,
          error: null,
        }),

      logout: () => {
        // Clear user/tenant-scoped persisted stores to prevent cross-account leakage
        try {
          const { useNotificationStore } = require("./notification-store");
          const { useCartStore } = require("./cart-store");
          useNotificationStore.getState().clearNotifications();
          useCartStore.getState().clearCart();
        } catch {
          // Ignore if stores unavailable
        }
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem("gf_remembered_email");
            window.localStorage.removeItem("members-search-presets");
          } catch {
            // Ignore storage access errors
          }
        }
        set({
          user: null,
          isAuthenticated: false,
          persistedAt: null,
          isLoading: false,
          error: null,
        });
      },

      updateUser: (updates) =>
        set((state) => ({
          user: state.user ? { ...state.user, ...updates } : null,
        })),

      clearError: () => set({ error: null }),
    }),
    {
      name: "eagle-gym-auth",
      partialize: (state) => ({
        user: state.user
          ? {
              id: state.user.id,
              firstName: state.user.firstName,
              lastName: state.user.lastName,
              name: state.user.name,
              role: state.user.role,
              status: state.user.status,
              avatar: state.user.avatar,
            }
          : null,
        isAuthenticated: state.isAuthenticated,
        persistedAt: state.persistedAt,
      }),
      onRehydrateStorage: () => (state) => {
        if (state && state.persistedAt && Date.now() - state.persistedAt > AUTH_STORE_TTL_MS) {
          state.logout();
        }
      },
    },
  ),
);

// ═══════════════════════════════════════════════════════════════
// Re-exports for backward compatibility
// Components that import from "@/stores/auth-store" will still work.
// New code should import directly from the individual store files.
// ═══════════════════════════════════════════════════════════════

export { useSidebarStore } from "./sidebar-store";
export { useThemeStore } from "./theme-store";
export { useNotificationStore } from "./notification-store";
export { useCartStore } from "./cart-store";
export { useModalStore } from "./modal-store";
