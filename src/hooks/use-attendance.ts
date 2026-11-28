import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getAttendanceLogs,
  checkInMember,
  checkOutMember,
} from "@/actions/admin/attendance-actions";

export function useAttendance(page = 1, limit = 10, search = "") {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["attendance", page, limit, search],
    queryFn: async () => {
      const res = await getAttendanceLogs(page, limit, search);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
  });

  const checkIn = useMutation({
    mutationFn: async (memberId: string) => {
      const res = await checkInMember(memberId);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
  });

  const checkOut = useMutation({
    mutationFn: async (attendanceId: string) => {
      const res = await checkOutMember(attendanceId);
      if (!res.success) throw new Error(res.error as string);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
  });

  return { ...query, checkIn, checkOut };
}
