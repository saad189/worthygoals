import { QueryClient, useQuery } from '@tanstack/react-query';
import { isToday as onToday } from 'date-fns';
import DashboardService, { DashboardData } from '@/services/dashboard.service';
import { TaskItem } from '@/models';
import { tasksQuery } from './useTasks';

interface UseDashboardResult {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<unknown>;
}

/**
 * A tap on a task on today is answered on its goal's page, from that goal's
 * list. Fetched as soon as the day comes in, so the tap still works with the
 * network gone.
 * ponytail: one request per goal with an open task, a handful in practice.
 */
function prefetchOpenTasks(client: QueryClient, day: DashboardData) {
  const open = [
    ...day.todaysTasks.filter((t) => t.status !== 'completed'),
    ...(day.yesterdaysTasks ?? []),
  ];
  new Set(open.map((t) => t.goalId)).forEach((goalId) => {
    const query = tasksQuery(goalId);
    const saved = client.getQueryData<TaskItem[]>(query.queryKey) ?? [];
    const isMissing = open.some((t) => t.goalId === goalId && !saved.some((s) => s.id === t.id));
    // Fetched just before midnight it is still fresh, without today's task.
    void client.prefetchQuery({ ...query, ...(isMissing && { staleTime: 0 }) });
  });
}

export default function useDashboard(): UseDashboardResult {
  // isFetching is read on every render, not only where it matters below: that
  // makes the refetch of a new day (useTimezoneSync) redraw the date as it starts.
  const { data, dataUpdatedAt, isFetching, isError, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: async (context) => {
      const day = await DashboardService.getDashboard();
      // Signed out meanwhile, these are not the next person's goals. Read only
      // now: a signal that is read earlier also ends the request on unmount.
      if (!context.signal.aborted) prefetchOpenTasks(context.client, day);
      return day;
    },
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
