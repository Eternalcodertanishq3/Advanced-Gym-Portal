import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getClasses, bookClass, deleteClass } from "@/actions/admin/class-actions";

export function useClasses(page = 1, limit = 10, search = "") {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["classes", page, limit, search],
    queryFn: async () => {
      const res = await getClasses(page, limit, search);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
  });

  const book = useMutation({
    mutationFn: async (scheduleId: string) => {
      const res = await bookClass(scheduleId);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["classes"] });
    },
  });

  const removeClass = useMutation({
    mutationFn: async (id: string) => {
      const res = await deleteClass(id);
      if (!res.success) throw new Error(res.error as string);
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["classes"] });
    },
  });

  return { ...query, book, removeClass };
}
