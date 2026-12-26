import { useCallback, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tasksService } from '@/services/tasks.service';
import { enqueueComplete, isAlreadyDone, isRetryable } from '@/helpers/taskOutbox';
import { syncPushToken } from '@/services/push.service';
import { CompleteTaskPayload } from '@/models';
import { markTaskStatus } from '@/hooks/useTasks';
import { endOfPastDay } from '@/helpers/DateUtil';
import { track, trackTaskAnswered } from '@/services/observability';

export function useCompleteTask(
  onSuccess?: (taskId: string, hasReaction: boolean) => void,
) {
  const queryClient = useQueryClient();
  const [mentorReaction, setMentorReaction] = useState<string | null>(null);
  const [safetyFlag, setSafetyFlag] = useState(false);
  const submittedAt = useRef(0);

  const mutation = useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: CompleteTaskPayload; answeredAt: number }) =>
      tasksService.complete(taskId, payload),
    onMutate: ({ taskId }) => markTaskStatus(queryClient, taskId, 'completed'),
    onSuccess: (response, { taskId }) => {
      // Prime push permission after a value moment — the OS shows the dialog
      // only once, and syncPushToken no-ops if already granted/registered.
      void syncPushToken({ prompt: true });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      // completions with mood ≥ 🙂 create board win cards
      queryClient.invalidateQueries({ queryKey: ['board'] });
      // a completion changes this week's per-goal counts (F3)
      queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
      const reactionText = response.mentorReaction ?? null;
      const wasSafetyFlag = response.safetyFlag ?? false;
      if (reactionText && !wasSafetyFlag) track('mentor_reaction_shown', { outcome: 'done', latency_ms: Date.now() - submittedAt.current });
      if (reactionText) setMentorReaction(reactionText);
      if (wasSafetyFlag) setSafetyFlag(true);
      onSuccess?.(taskId, !!reactionText || wasSafetyFlag);
    },
    onError: async (err, { taskId, payload, answeredAt }) => {
      // Only what isRetryable() says can still succeed is queued for retry.
      // A 409 means the server already has it; any other 4xx is final, so the
      // optimistic status is rolled back to the server's truth instead of
      // being queued (and re-sent) forever.
      if (isRetryable(err)) {
        await enqueueComplete(taskId, payload, answeredAt);
      } else if (!isAlreadyDone(err)) {
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      }
      onSuccess?.(taskId, false);
    },
  });

  // `day` is the task's own ("YYYY-MM-DD"): an answer for an earlier one counts there.
  const complete = useCallback(
    (taskId: string, answer: CompleteTaskPayload, day?: string | null) => {
      submittedAt.current = Date.now();
      const answeredAt = endOfPastDay(day);
      const payload = answeredAt ? { ...answer, answeredAt } : answer;
      void trackTaskAnswered({ outcome: 'done' });
      mutation.mutate({ taskId, payload, answeredAt: submittedAt.current });
    },
    [mutation],
  );

  const clearReaction = useCallback(() => {
    setMentorReaction(null);
    setSafetyFlag(false);
  }, []);

  return {
    complete,
    submitting: mutation.isPending,
    mentorReaction,
    safetyFlag,
    clearReaction,
  };
}
