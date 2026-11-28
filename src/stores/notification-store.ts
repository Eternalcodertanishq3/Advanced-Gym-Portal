import { create } from "zustand";
import { persist } from "zustand/middleware";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Notification Store
// ═══════════════════════════════════════════════════════════════

const MAX_STORED_NOTIFICATIONS = 100;

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  type: string;
  isRead: boolean;
  createdAt: string;
}

interface NotificationState {
  scopeKey: string | null;
  notifications: NotificationItem[];
  unreadCount: number;
  syncScope: (scopeKey: string | null) => void;
  setNotifications: (notifications: NotificationItem[]) => void;
  addNotification: (notification: NotificationItem) => void;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNotifications: () => void;
}

function countUnread(list: NotificationItem[]): number {
  return list.reduce((acc, n) => (n.isRead ? acc : acc + 1), 0);
}

export const useNotificationStore = create<NotificationState>()(
  persist(
    (set) => ({
      scopeKey: null,
      notifications: [],
      unreadCount: 0,

      syncScope: (scopeKey) =>
        set((state) => {
          if (state.scopeKey === scopeKey) return state;
          return { scopeKey, notifications: [], unreadCount: 0 };
        }),

      setNotifications: (notifications) => {
        const bounded = notifications.slice(0, MAX_STORED_NOTIFICATIONS);
        set({
          notifications: bounded,
          unreadCount: countUnread(bounded),
        });
      },

      addNotification: (notification) =>
        set((state) => {
          if (state.notifications.some((n) => n.id === notification.id)) {
            return state;
          }
          const next = [notification, ...state.notifications].slice(0, MAX_STORED_NOTIFICATIONS);
          return {
            notifications: next,
            unreadCount: countUnread(next),
          };
        }),

      markAsRead: (id) =>
        set((state) => {
          const next = state.notifications.map((n) => (n.id === id ? { ...n, isRead: true } : n));
          return {
            notifications: next,
            unreadCount: countUnread(next),
          };
        }),

      markAllAsRead: () =>
        set((state) => ({
          notifications: state.notifications.map((n) => ({ ...n, isRead: true })),
          unreadCount: 0,
        })),

      clearNotifications: () => set({ scopeKey: null, notifications: [], unreadCount: 0 }),
    }),
    {
      name: "eagle-gym-notifications",
    },
  ),
);
