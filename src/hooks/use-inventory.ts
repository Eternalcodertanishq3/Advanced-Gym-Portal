import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getInventoryItems, updateInventoryQuantity } from "@/actions/admin/inventory-actions";

export function useInventory(page = 1, limit = 10, search = "") {
  const queryClient = useQueryClient();
  const queryKey = ["inventory", page, limit, search];

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const res = await getInventoryItems(page, limit, search);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
  });

  const updateQuantity = useMutation({
    mutationFn: async ({ id, quantity }: { id: string; quantity: number }) => {
      const res = await updateInventoryQuantity(id, quantity);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
    onMutate: async ({ id, quantity }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<any>(queryKey);
      if (previous?.items) {
        queryClient.setQueryData(queryKey, {
          ...previous,
          items: previous.items.map((item: any) =>
            item.id === id ? { ...item, stock: quantity } : item,
          ),
        });
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
    },
  });

  return { ...query, updateQuantity };
}
