import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { goalsApiService } from '@/services/goals.service';
import { tasksService } from '@/services/tasks.service';
import type { ApiCreateGoalPayload } from '@/types/api';
import { track } from '@/services/observability';
import Storage from '@/helpers/StorageUtilAsync';
import { queuedAnswers } from '@/helpers/taskOutbox';
import { sendQueuedAnswers } from '@/hooks/useOutboxDrain';
import { UNANSWERED_GOAL } from '@/constants/Storage';

const DAY_MS = 24 * 60 * 60 * 1000;
const SEND_WAIT_MS = 15_000;

/**
 * An answer to this goal's task that still waits on this phone, sent after the
 * goal is replaced, marked the new task done. Throws when it can't be sent now.
 * Those of other goals hold nothing up: the wizard can't be left meanwhile, and
 * each may take a minute.
 */
async function sendAnswersOf(goalId: string, queryClient: QueryClient) {
  if (!(await queuedAnswers()).length) return;
  const tasks = await tasksService.list(goalId).catch((err) => {
    if (axios.isAxiosError(err) && err.response?.status === 404) return []; // never saved
    throw err;
  });
  const isWaiting = async () =>
    (await queuedAnswers()).some(({ taskId }) => tasks.some((t) => t.id === taskId));
  if (!(await isWaiting())) return;
  await Promise.race([
    sendQueuedAnswers(queryClient),
    new Promise((resolve) => setTimeout(resolve, SEND_WAIT_MS)),
  ]);
  if (await isWaiting()) throw new Error('An answer to this goal is not sent yet');
}

/**
 * Creating a goal must refresh the goals list AND the dashboard (today screen),
 * same event-driven invalidation the completion/status mutations already use —
 * otherwise a new goal only appears after a manual app refresh.
 */
export function useCreateGoal({ onboarding = false }: { onboarding?: boolean } = {}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: async (payload: ApiCreateGoalPayload) => {
      // Before the request, for an app killed during it. The wizard's last step
      // reads this. A phone that can't store it signs all the same.
      if (payload.id) {
        const before = await Storage.getItem(UNANSWERED_GOAL).catch(() => null);
        if (before === payload.id) await sendAnswersOf(payload.id, queryClient);
        await Storage.setItem(UNANSWERED_GOAL, payload.id, DAY_MS).catch(() => undefined);
      }
      const goal = await goalsApiService.create(payload);
      // Another one may be on its way: a page opened over this wizard can start one.
      const waiting = await Storage.getItem(UNANSWERED_GOAL).catch(() => null);
      if (waiting === payload.id) {
        await Storage.removeItem(UNANSWERED_GOAL).catch(() => undefined);
      }
      return goal;
    },
    onSuccess: (_goal, payload) => {
      track('goal_signed', {
        has_stake: !!payload.stakeAmount,
        has_deadline: !!payload.deadline,
        onboarding,
      });
    },
    // After a failed try too: it may be saved all the same, and they go back.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['goals'] });
      // Signed again, a goal keeps its task's id under a new name and day, so the
      // dashboard would not look for it again: the old one, answered, was another day's.
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      // one row per active goal
      queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
    },
  });

  return {
    createGoal: (payload: ApiCreateGoalPayload) => mutation.mutateAsync(payload),
    saving: mutation.isPending,
  };
}
