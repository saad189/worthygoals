import { useCallback, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tasksService } from '@/services/tasks.service';
import { ANSWER_QUEUED, enqueueExplain, isRetryable } from '@/helpers/taskOutbox';
import { goalsApiService } from '@/services/goals.service';
import { PUSH_MAX } from '@/constants/Goals';
import { ApiGoal, ExplainTaskPayload } from '@/models';
import { markTaskStatus, showTaskStatus } from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToastNotification';
import { endOfPastDay } from '@/helpers/DateUtil';
import { track, trackTaskAnswered } from '@/services/observability';

const PUSH_FAILED = "Couldn't push harder this time. Your answer is saved.";

export function useExplainTask(
  onSuccess?: (taskId: string, hasReaction: boolean, recorded: boolean) => void,
) {
  const queryClient = useQueryClient();
  const { showInfoMessage, showErrorMessage } = useToast();
  const [mentorReaction, setMentorReaction] = useState<string | null>(null);
  const [safetyFlag, setSafetyFlag] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const submittedAt = useRef(0);
  const clearedAt = useRef(0);

  const mutation = useMutation({
    mutationFn: ({ taskId, payload }: { taskId: string; payload: ExplainTaskPayload; answeredAt: number }) =>
      tasksService.explain(taskId, payload),
    onMutate: ({ taskId }) => markTaskStatus(queryClient, taskId, 'skipped'),
    onSuccess: (response, { taskId, answeredAt }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      // a skip changes today's counts + this week's per-goal counts, so the
      // dashboard ring/week-strip and the weekly review both go stale (F3)
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
      const wasSafetyFlag = response.safetyFlag ?? false;
      // The sheet has been opened for another task since: only the resources
      // may take it over from what is being written there.
      const late = answeredAt < clearedAt.current && !wasSafetyFlag;
      const reactionText = (!late && response.mentorReaction) || null;
      if (reactionText && !wasSafetyFlag) track('mentor_reaction_shown', { outcome: 'not_done', latency_ms: Date.now() - submittedAt.current });
      if (reactionText) setMentorReaction(reactionText);
      if (wasSafetyFlag) setSafetyFlag(true);
      if (!late) setRecorded(true);
      onSuccess?.(taskId, !!reactionText || wasSafetyFlag, true);
    },
    onError: async (err, { taskId, payload, answeredAt }) => {
      // Only what isRetryable() says can still succeed is queued for retry.
      // Any other 4xx is final (a 409: the server has an answer, maybe not this
      // one), so the optimistic status is rolled back to the server's truth
      // instead of being queued (and re-sent) forever.
      if (isRetryable(err)) {
        if (await enqueueExplain(taskId, payload, answeredAt)) {
          // A first load of the day may have come in since, without this answer.
          showTaskStatus(queryClient, taskId, 'skipped');
          showInfoMessage(ANSWER_QUEUED);
        }
      } else {
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      }
      onSuccess?.(taskId, false, false);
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

  // "Push harder": one step up. The answer is already recorded, so a raise that
  // fails takes nothing with it.
  const { mutate: pushHarder } = useMutation({
    mutationFn: (goal: Pick<ApiGoal, 'id' | 'pushLevel'>) =>
      goalsApiService.update(goal.id, { pushLevel: Math.min(goal.pushLevel + 1, PUSH_MAX) }),
    // Safe to send twice: it names the level, not the step.
    retry: 1,
    onSuccess: (goal) => {
      queryClient.setQueryData<ApiGoal[]>(['goals'], (prev) =>
        prev?.map((g) => (g.id === goal.id ? goal : g)),
      );
      // Goal edit shows the level.
      queryClient.invalidateQueries({ queryKey: ['goals'] });
    },
    onError: () => showErrorMessage(PUSH_FAILED),
  });

  const clearReaction = useCallback(() => {
    clearedAt.current = Date.now();
    setMentorReaction(null);
    setSafetyFlag(false);
    setRecorded(false);
  }, []);

  return {
    explain,
    /** The task whose answer is on its way; the sheet may be about the next one. */
    submittingId: mutation.isPending ? mutation.variables.taskId : null,
    /** The server has the answer the sheet is about. */
    recorded,
    mentorReaction,
    safetyFlag,
    pushHarder,
    clearReaction,
  };
}
