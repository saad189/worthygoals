import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { drainOutbox, queuedAnswers } from '@/helpers/taskOutbox';
import { showTaskStatus } from '@/hooks/useTasks';

/**
 * Flushes queued offline completions/explanations on app start, whenever the
 * app returns to the foreground, and when a fetch works again. Mount once, inside
 * the QueryClientProvider, so synced entries can refresh the affected caches.
 */
export function useOutboxDrain() {
  const queryClient = useQueryClient();
  const drainingRef = useRef(false);

  useEffect(() => {
    const drain = async () => {
      if (drainingRef.current) return;
      drainingRef.current = true;
      try {
        const settled = await drainOutbox();
        if (settled > 0) {
          // 'profile' for a queued onboarding choice (tone + mentor), 'goals' for
          // a queued "Push harder".
          ['goals', 'tasks', 'dashboard', 'board', 'weekly-review', 'profile'].forEach((key) => {
            queryClient.invalidateQueries({ queryKey: [key] });
          });
        }
      } finally {
        drainingRef.current = false;
      }
    };

    // What was just fetched doesn't have the queued answers in it yet.
    const keepAnswers = async () => {
      for (const { taskId, status } of await queuedAnswers()) {
        showTaskStatus(queryClient, taskId, status);
      }
    };

    drain();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') drain();
    });
    // ponytail: the first screen that loads says the network is back. With no
    // screen loading, the queue waits for the next foreground.
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success' && !event.action.manual) {
        void keepAnswers();
        drain();
      }
    });
    return () => {
      sub.remove();
      unsubscribe();
    };
  }, [queryClient]);
}
