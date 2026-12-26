import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import ApiService from '@/services/api.service';

// The zone the server last accepted, for this app run. Module-level so a
// remount doesn't re-send it. An object, replaced on sign-out, so a request
// still in flight then can't mark the next user as synced.
let synced: { tz: string | null } = { tz: null };

export const deviceTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/**
 * Keeps users.timezone equal to the device's zone. The server computes every
 * "today" — the today screen, roll-forward, streaks, the week, push hours — in
 * it, so a user who lands in another zone gets their new local day as soon as
 * the app comes back to the foreground. Mount once, inside the signed-in tabs.
 */
export function useTimezoneSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const refetchDay = () => {
      for (const key of DAY_DEPENDENT_QUERIES) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    };
    const sync = async () => {
      const tz = deviceTimeZone();
      const session = synced;
      if (tz === session.tz) return;
      try {
        await ApiService.put('/users/profile', { timezone: tz });
        session.tz = tz;
        // The server may have held another zone (the app was closed during
        // the move), so what was fetched before this may be the wrong day.
        refetchDay();
      } catch {
        // Retried on the next foreground; the server keeps the last zone.
      }
    };

    sync();
    // The tabs stay mounted overnight and nothing else refetches them, so the
    // first foreground of a new day has to, or midnight itself when it passes
    // with the app open.
    let day = new Date().toDateString();
    const checkDay = () => {
      const now = new Date().toDateString();
      if (now !== day) refetchDay();
      day = now;
    };
    const timer = setInterval(checkDay, 60_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      sync();
      checkDay();
    });
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [queryClient]);
}

const DAY_DEPENDENT_QUERIES = ['dashboard', 'tasks', 'weekly-review', 'board'];

/** Called on sign-out: the next user's zone has not been sent yet. */
export const resetTimezoneSync = () => {
  synced = { tz: null };
};
