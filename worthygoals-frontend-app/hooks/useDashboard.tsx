import { useQuery } from '@tanstack/react-query';
import DashboardService, { DashboardData } from '@/services/dashboard.service';

interface UseDashboardResult {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<unknown>;
}

export default function useDashboard(): UseDashboardResult {
  // isFetching is read on every render, not only where it matters below: that
  // makes the refetch of a new day (useTimezoneSync) redraw the date as it starts.
  const { data, dataUpdatedAt, isFetching, isError, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => DashboardService.getDashboard(),
  });
  // A day saved yesterday (still mounted, or restored from the phone) isn't
  // today: it read "Today's list is done" in the morning. With no data, this is 1970.
  const isToday = new Date(dataUpdatedAt).toDateString() === new Date().toDateString();

  return {
    data: isToday ? (data ?? null) : null,
    loading: !isToday && (isFetching || !isError),
    error: isError ? 'Could not load dashboard' : null,
    refresh: () => refetch(),
  };
}
