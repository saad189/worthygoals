import { useQuery } from '@tanstack/react-query';
import { isToday as onToday } from 'date-fns';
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
    // Saved at 23:58 it is still fresh at 00:01: with nothing fetching it, the
    // screen stayed on "Loading your day…".
    refetchOnMount: ({ state }) => onToday(state.dataUpdatedAt) || 'always',
  });
  // A day saved yesterday (still mounted, or restored from the phone) isn't
  // today: it read "Today's list is done" in the morning. With no data, this is 1970.
  const isToday = onToday(dataUpdatedAt);

  return {
    data: isToday ? (data ?? null) : null,
    loading: !isToday && (isFetching || !isError),
    error: isError ? 'Could not load dashboard' : null,
    refresh: () => refetch(),
  };
}
