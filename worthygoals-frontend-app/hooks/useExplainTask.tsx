import { useCallback, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tasksService } from '@/services/tasks.service';
import { enqueueExplain, isAlreadyDone, isRetryable } from '@/helpers/taskOutbox';
import { ExplainTaskPayload } from '@/models';
import { markTaskStatus } from '@/hooks/useTasks';
import { endOfPastDay } from '@/helpers/DateUtil';
import { track, trackTaskAnswered } from '@/services/observability';

export function useExplainTask(
  onSuccess?: (taskId: string, hasReaction: boolean) => void,
) {
  const queryClient = useQueryClient();
  const [mentorReaction, setMentorReaction] = useState<string | null>(null);
  const [safetyFlag, setSafetyFlag] = useState(false);
  const submittedAt = useRef(0);

  const mutation = useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: ExplainTaskPayload; answeredAt: number }) =>
      tasksService.explain(taskId, payload),
    onMutate: ({ taskId }) => markTaskStatus(queryClient, taskId, 'skipped'),
    onSuccess: (response, { taskId, payload }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      // a skip changes today's counts + this week's per-goal counts, so the
      // dashboard ring/week-strip and the weekly review both go stale (F3)
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
      // The goal carries the push level that goal edit shows.
      if (payload.pushHarder) queryClient.invalidateQueries({ queryKey: ['goals'] });
      const reactionText = response.mentorReaction ?? null;
      const wasSafetyFlag = response.safetyFlag ?? false;
      if (reactionText && !wasSafetyFlag) track('mentor_reaction_shown', { outcome: 'not_done', latency_ms: Date.now() - submittedAt.current });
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
        await enqueueExplain(taskId, payload, answeredAt);
      } else if (!isAlreadyDone(err)) {
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      }
      onSuccess?.(taskId, false);
    },
  });

  // `day` is the task's own ("YYYY-MM-DD"): an answer for an earlier one counts there.
  const explain = useCallback(
    (taskId: string, answer: ExplainTaskPayload, day?: string | null) => {
      submittedAt.current = Date.now();
      const answeredAt = endOfPastDay(day);
      const payload = answeredAt ? { ...answer, answeredAt } : answer;
      void trackTaskAnswered({ outcome: 'not_done', miss_reason: payload.reason });
      mutation.mutate({ taskId, payload, answeredAt: submittedAt.current });
    },
    [mutation],
  );

  const clearReaction = useCallback(() => {
    setMentorReaction(null);
    setSafetyFlag(false);
  }, []);

  return {
    explain,
    submitting: mutation.isPending,
    mentorReaction,
    safetyFlag,
    clearReaction,
  };
}
