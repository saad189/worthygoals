import { QueryClient, QueryKey, useQuery } from '@tanstack/react-query';
import { isToday } from 'date-fns';
import { tasksService } from '@/services/tasks.service';
import type { DashboardData } from '@/services/dashboard.service';
import { TaskItem, TaskStatus } from '@/models';

export const tasksQuery = (goalId: string | null) => ({
  queryKey: ['tasks', goalId],
  queryFn: () => tasksService.list(goalId!),
});

export function useTasks(goalId: string | null) {
  const query = useQuery({
    ...tasksQuery(goalId),
    enabled: !!goalId,
    // placeholderData, not initialData — initialData counts as fresh cache
    // and suppresses the first fetch for the whole staleTime window.
    placeholderData: [] as TaskItem[],
  });

  return {
    tasks: query.data ?? [],
    // isLoading is never true with placeholderData (the query is "success"
    // from the first render); "showing the placeholder while fetching" is.
    loading: query.isPlaceholderData && query.isFetching,
    // A refresh that fails (offline) leaves the list it already had on screen.
    error: query.isError && !query.data ? 'Failed to load tasks' : null,
    refetch: () => query.refetch(),
  };
}

/**
 * Mark a task answered in every cached ['tasks', goalId] list and on the today
 * screen. Called from the complete/explain mutations' onMutate, i.e. before the
 * request.
 *
 * It used to run from the screen's onSuccess callback, *after*
 * invalidateQueries had started the refetch — so online it was always
 * overwritten and did nothing. It stays applied on error on purpose: a failed
 * request is queued in the offline outbox, and the task is done locally.
 */
export async function markTaskStatus(
  queryClient: QueryClient,
  taskId: string,
  status: Exclude<TaskStatus, 'pending'>,
): Promise<void> {
  // Not the first load of a day: nothing would start it again once the answer is
  // queued, and today would read "Loading your day…" for good.
  await queryClient.cancelQueries({
    predicate: ({ queryKey, state }) =>
      ['tasks', 'dashboard'].includes(String(queryKey[0])) && isToday(state.dataUpdatedAt),
  });
  showTaskStatus(queryClient, taskId, status);
}

/** The cached lists and the today screen as they are with this answer in. */
export function showTaskStatus(
  queryClient: QueryClient,
  taskId: string,
  status: Exclude<TaskStatus, 'pending'>,
): void {
  // As old as it was: stamped with now, what was fetched yesterday passes for
  // today's, and isn't fetched again.
  const change = <T,>(queryKey: QueryKey, to: (prev: T) => T) =>
    queryClient.setQueryData(queryKey, (prev: T | undefined) => prev && to(prev), {
      updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt,
    });
  for (const [key] of queryClient.getQueriesData({ queryKey: ['tasks'] })) {
    change<TaskItem[]>(key, (tasks) =>
      tasks.map((t) => (t.id === taskId ? { ...t, status } : t)),
    );
  }
  // Yesterday's isn't on screen (useDashboard), and a write would clear the error
  // that lets the user retry.
  if (!isToday(queryClient.getQueryState(['dashboard'])?.dataUpdatedAt ?? 0)) return;
  // Counted as the server does: a skipped task isn't left to do, and
  // yesterday's answer is not part of today's ring.
  change<DashboardData>(['dashboard'], (prev) => {
    const others = (t: { id: string }) => t.id !== taskId;
    const { completed, total } = prev.todayProgress;
    return {
      ...prev,
      todaysTasks: prev.todaysTasks.filter(others),
      yesterdaysTasks: prev.yesterdaysTasks?.filter(others),
      todayProgress: prev.todaysTasks.every(others)
        ? prev.todayProgress
        : status === 'completed'
          ? { completed: completed + 1, total }
          : { completed, total: total - 1 },
    };
  });
}
