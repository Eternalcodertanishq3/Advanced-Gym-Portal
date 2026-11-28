import { useQuery } from "@tanstack/react-query";
import { getSubscriptions } from "@/actions/admin/subscription-management-actions";

export function useSubscriptions(page = 1, limit = 10, search = "") {
  const query = useQuery({
    queryKey: ["subscriptions", page, limit, search],
    queryFn: async () => {
      const res = await getSubscriptions(page, limit, search);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
  });

  return { ...query };
}
