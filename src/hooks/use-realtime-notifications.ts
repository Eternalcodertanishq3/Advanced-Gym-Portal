"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNotificationStore } from "@/stores/notification-store";
import { useCartStore } from "@/stores/cart-store";
import Pusher from "pusher-js";
import { toast } from "sonner";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — Singleton Realtime Notifications & Query Sync
 * ═══════════════════════════════════════════════════════════════
 */

let sharedPusher: Pusher | null = null;
let sharedScopeKey: string | null = null;
let refCount = 0;

function getOrCreatePusher(key: string, scopeKey: string): Pusher {
  if (sharedPusher && sharedScopeKey === scopeKey) {
    return sharedPusher;
  }

  if (sharedPusher) {
    try {
      sharedPusher.disconnect();
    } catch {
      // Ignore cleanup error
    }
    sharedPusher = null;
  }

  if (process.env.NODE_ENV === "development") {
    Pusher.logToConsole = false;
  }

  sharedPusher = new Pusher(key, {
    cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER || "ap2",
    authEndpoint: "/api/pusher/auth",
  });
  sharedScopeKey = scopeKey;
  return sharedPusher;
}

export function useRealtimeNotifications(
  userId: string | undefined,
  tenantId: string | null | undefined,
) {
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore((state) => state.addNotification);
  const setNotifications = useNotificationStore((state) => state.setNotifications);
  const syncNotifScope = useNotificationStore((state) => state.syncScope);
  const syncCartScope = useCartStore((state) => state.syncScope);

  useEffect(() => {
    const scopeKey = userId ? `${userId}:${tenantId || "global"}` : null;
    syncNotifScope(scopeKey);
    syncCartScope(scopeKey);

    const key = process.env.NEXT_PUBLIC_PUSHER_KEY;
    if (!userId || !key || !scopeKey) return;

    refCount += 1;
    const pusher = getOrCreatePusher(key, scopeKey);

    // 1. Direct targeted user channel
    const userChannelName = `private-user-${userId}`;
    const userChannel = pusher.subscribe(userChannelName);

    const handleUserNotification = (data: any) => {
      addNotification({
        id: data.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        title: data.title || "Notification Received",
        body: data.body || "",
        type: data.type || "INFO",
        isRead: false,
        createdAt: data.createdAt || new Date().toISOString(),
      });
      toast.info(data.title || "Notification", { description: data.body });
      queryClient.invalidateQueries({ queryKey: ["notifications-admin"] });
    };

    const handleUserPaymentUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      queryClient.invalidateQueries({ queryKey: ["payment-stats"] });
      queryClient.invalidateQueries({ queryKey: ["subscriptions"] });
    };

    userChannel.bind("notification", handleUserNotification);
    userChannel.bind("payment:updated", handleUserPaymentUpdate);
    userChannel.bind("subscription:updated", handleUserPaymentUpdate);

    // 2. Tenant-scoped broadcast & entity sync channel
    const tenantChannelName = tenantId ? `private-tenant-${tenantId}` : null;
    const tenantChannel = tenantChannelName ? pusher.subscribe(tenantChannelName) : null;

    const handleTenantBroadcast = (data: any) => {
      addNotification({
        id: data.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        title: data.title || "Gym Announcement",
        body: data.body || "",
        type: data.type || "SYSTEM",
        isRead: false,
        createdAt: data.createdAt || new Date().toISOString(),
      });
      toast.success(data.title || "Announcement", { description: data.body });
      queryClient.invalidateQueries({ queryKey: ["notifications-admin"] });
    };

    const handleAttendanceUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    };

    const handleClassUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["classes"] });
    };

    const handleInventoryUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      queryClient.invalidateQueries({ queryKey: ["payment-stats"] });
    };

    const handleMemberUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    };

    const handleEquipmentUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ["equipment"] });
    };

    if (tenantChannel) {
      tenantChannel.bind("broadcast", handleTenantBroadcast);
      tenantChannel.bind("attendance:updated", handleAttendanceUpdate);
      tenantChannel.bind("class:updated", handleClassUpdate);
      tenantChannel.bind("inventory:updated", handleInventoryUpdate);
      tenantChannel.bind("payment:updated", handleUserPaymentUpdate);
      tenantChannel.bind("member:updated", handleMemberUpdate);
      tenantChannel.bind("equipment:updated", handleEquipmentUpdate);
    }

    // 3. Reconnect catch-up: resync missed notifications & active queries after outage
    let wasDisconnected = false;
    const handleStateChange = async (states: { previous: string; current: string }) => {
      if (states.current === "disconnected" || states.current === "unavailable") {
        wasDisconnected = true;
      } else if (states.current === "connected" && wasDisconnected) {
        wasDisconnected = false;
        try {
          const { getNotifications } = await import("@/actions/shared/notification-actions");
          const res = await getNotifications(userId);
          if (res.success && res.data) {
            setNotifications(
              res.data.map((n) => ({
                id: n.id,
                title: n.title,
                body: n.body,
                type: n.type,
                isRead: n.isRead,
                createdAt:
                  n.createdAt instanceof Date ? n.createdAt.toISOString() : String(n.createdAt),
              })),
            );
          }
        } catch {
          // Ignore catch-up error
        }
        queryClient.invalidateQueries();
      }
    };

    pusher.connection.bind("state_change", handleStateChange);

    return () => {
      userChannel.unbind("notification", handleUserNotification);
      userChannel.unbind("payment:updated", handleUserPaymentUpdate);
      userChannel.unbind("subscription:updated", handleUserPaymentUpdate);

      if (tenantChannel) {
        tenantChannel.unbind("broadcast", handleTenantBroadcast);
        tenantChannel.unbind("attendance:updated", handleAttendanceUpdate);
        tenantChannel.unbind("class:updated", handleClassUpdate);
        tenantChannel.unbind("inventory:updated", handleInventoryUpdate);
        tenantChannel.unbind("payment:updated", handleUserPaymentUpdate);
        tenantChannel.unbind("member:updated", handleMemberUpdate);
        tenantChannel.unbind("equipment:updated", handleEquipmentUpdate);
      }

      pusher.connection.unbind("state_change", handleStateChange);

      refCount = Math.max(0, refCount - 1);
      if (refCount === 0 && sharedPusher === pusher) {
        pusher.unsubscribe(userChannelName);
        if (tenantChannelName) {
          pusher.unsubscribe(tenantChannelName);
        }
        pusher.disconnect();
        sharedPusher = null;
        sharedScopeKey = null;
      }
    };
  }, [
    userId,
    tenantId,
    addNotification,
    setNotifications,
    syncNotifScope,
    syncCartScope,
    queryClient,
  ]);
}
