import { useCallback, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tasksService } from '@/services/tasks.service';
import { ANSWER_QUEUED, enqueueComplete, isRetryable } from '@/helpers/taskOutbox';
import { syncPushToken } from '@/services/push.service';
import { CompleteTaskPayload } from '@/models';
import { markTaskStatus, showTaskStatus } from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToastNotification';
import { endOfPastDay } from '@/helpers/DateUtil';
import { track, trackTaskAnswered } from '@/services/observability';

export function useCompleteTask(
  onSuccess?: (taskId: string, hasReaction: boolean) => void,
) {
  const queryClient = useQueryClient();
  const { showInfoMessage } = useToast();
  const [mentorReaction, setMentorReaction] = useState<string | null>(null);
  const [safetyFlag, setSafetyFlag] = useState(false);
  const submittedAt = useRef(0);
  const clearedAt = useRef(0);

  const mutation = useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: CompleteTaskPayload; answeredAt: number }) =>
      tasksService.complete(taskId, payload),
    onMutate: ({ taskId, payload, answeredAt }) =>
      markTaskStatus(queryClient, taskId, 'completed', payload.answeredAt ?? answeredAt),
    onSuccess: (response, { taskId, answeredAt }) => {
      // Prime push permission after a value moment — the OS shows the dialog
      // only once, and syncPushToken no-ops if already granted/registered.
      void syncPushToken({ prompt: true });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      // completions with mood ≥ 🙂 create board win cards
      queryClient.invalidateQueries({ queryKey: ['board'] });
      // a completion changes this week's per-goal counts (F3)
      queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
      const wasSafetyFlag = response.safetyFlag ?? false;
      // The sheet has been opened for another task since: only the resources
      // may take it over from what is being written there.
      const late = answeredAt < clearedAt.current && !wasSafetyFlag;
      const reactionText = (!late && response.mentorReaction) || null;
      if (reactionText && !wasSafetyFlag) track('mentor_reaction_shown', { outcome: 'done', latency_ms: Date.now() - submittedAt.current });
      if (reactionText) setMentorReaction(reactionText);
      if (wasSafetyFlag) setSafetyFlag(true);
      onSuccess?.(taskId, !!reactionText || wasSafetyFlag);
    },
    onError: async (err, { taskId, payload, answeredAt }) => {
      // Only what isRetryable() says can still succeed is queued for retry.
      // Any other 4xx is final (a 409: the server has an answer, maybe not this
      // one), so the optimistic status is rolled back to the server's truth
      // instead of being queued (and re-sent) forever.
      if (isRetryable(err)) {
        if (await enqueueComplete(taskId, payload, answeredAt)) {
          // A first load of the day may have come in since, without this answer.
          showTaskStatus(queryClient, taskId, 'completed', payload.answeredAt ?? answeredAt);
          showInfoMessage(ANSWER_QUEUED);
        }
      } else {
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
    clearedAt.current = Date.now();
    setMentorReaction(null);
    setSafetyFlag(false);
  }, []);

  return {
    complete,
    /** The task whose answer is on its way; the sheet may be about the next one. */
    submittingId: mutation.isPending ? mutation.variables.taskId : null,
    mentorReaction,
    safetyFlag,
    clearReaction,
  };
}
