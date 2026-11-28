"use client";

import { useQuery } from "@tanstack/react-query";
import { useAuth } from "./use-auth";
import { getUserProfile } from "@/actions/auth/auth-actions";

export function useUser() {
  const { user: authUser } = useAuth();

  const profile = useQuery({
    queryKey: ["profile", authUser?.id],
    queryFn: async () => {
      if (!authUser?.id) return null;
      const res = await getUserProfile(authUser.id);
      if (!res.success) return authUser;
      return res.data ?? authUser;
    },
    enabled: !!authUser?.id,
  });

  return {
    ...profile,
    user: profile.data,
  };
}
