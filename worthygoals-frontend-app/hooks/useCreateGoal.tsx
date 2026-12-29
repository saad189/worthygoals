import { useMutation, useQueryClient } from '@tanstack/react-query';
import { goalsApiService } from '@/services/goals.service';
import type { ApiCreateGoalPayload } from '@/types/api';
import { track } from '@/services/observability';

/**
 * Creating a goal must refresh the goals list AND the dashboard (today screen),
 * same event-driven invalidation the completion/status mutations already use —
 * otherwise a new goal only appears after a manual app refresh.
 */
export function useCreateGoal({ onboarding = false }: { onboarding?: boolean } = {}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: goalsApiService.create,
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
