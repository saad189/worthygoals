import { useMutation, useQueryClient } from '@tanstack/react-query';
import { goalsApiService } from '@/services/goals.service';
import type { ApiCreateGoalPayload } from '@/types/api';
import { track } from '@/services/observability';
import Storage from '@/helpers/StorageUtilAsync';
import { UNANSWERED_GOAL } from '@/constants/Storage';

const DAY_MS = 24 * 60 * 60 * 1000;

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
    // It may be saved all the same: show it to someone who goes back instead.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ['goals'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onSuccess: (_goal, payload) => {
      track('goal_signed', {
        has_stake: !!payload.stakeAmount,
        has_deadline: !!payload.deadline,
        onboarding,
      });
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
