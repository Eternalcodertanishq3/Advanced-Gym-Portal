import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getMembers,
  archiveMember,
  bulkArchiveMembers,
} from "@/actions/admin/member-management-actions";

export function useMembers(page = 1, limit = 10, search = "", branchId?: string) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["members", page, limit, search, branchId],
    queryFn: async () => {
      const res = await getMembers(page, limit, search, branchId);
      if (!res.success) throw new Error(res.error as string);
      return res;
    },
  });

  const archive = useMutation({
    mutationFn: async (id: string) => {
      const res = await archiveMember(id);
      if (!res.success) throw new Error(res.error as string);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
  });

  const bulkArchive = useMutation({
    mutationFn: async (ids: string[]) => {
      const res = await bulkArchiveMembers(ids);
      if (!res.success) throw new Error(res.error as string);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
  });

  return { ...query, archive, bulkArchive };
}
