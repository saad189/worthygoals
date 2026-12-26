import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { goalsApiService } from '@/services/goals.service';
import type { ApiCreateGoalPayload } from '@/types/api';
import { ApiGoal } from '@/models';
import { track } from '@/services/observability';

/**
 * Creating a goal must refresh the goals list AND the dashboard (today screen),
 * same event-driven invalidation the completion/status mutations already use —
 * otherwise a new goal only appears after a manual app refresh.
 */
export function useCreateGoal({ onboarding = false }: { onboarding?: boolean } = {}) {
  const queryClient = useQueryClient();
  // The goals there were before the first try at signing.
  const before = useRef<Set<string>>(null);

  const mutation = useMutation({
    mutationFn: async (payload: ApiCreateGoalPayload) => {
      // A try that timed out may have been saved: look before signing it twice.
      const known = before.current;
      const saved =
        known &&
        (await goalsApiService.list()).find(
          (g) =>
            !known.has(g.id) &&
            g.title === payload.title &&
            (g.description || undefined) === payload.description &&
            g.mentorId === payload.mentorId,
        );
      before.current ??= new Set(
        queryClient.getQueryData<ApiGoal[]>(['goals'])?.map((g) => g.id),
      );
      return saved || goalsApiService.create(payload);
    },
    // It may be there all the same: show it to someone who goes back instead.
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
