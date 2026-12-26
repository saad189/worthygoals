import { AppState } from 'react-native';
import { Query, QueryClient, defaultShouldDehydrateQuery, focusManager } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import Constants from 'expo-constants';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 1000 * 60 * 60 * 24,  // 24 h — keep cached data for offline reads
      staleTime: 1000 * 60 * 5,     // 5 min — background refetch window
      retry: 2,
    },
  },
});

// React Query watches the browser's window, which a phone doesn't have: back from
// the background, what is on screen stayed as old as it was until a pull. Now
// what is past its staleTime is fetched again. The forms keep what is typed in
// their own state, on top of the query, so a refetch can't take it.
focusManager.setEventListener((setFocused) => {
  const sub = AppState.addEventListener('change', (state) => setFocused(state === 'active'));
  return () => sub.remove();
});
// Costs an AI reply per goal: only opening it, or a pull, asks for it.
queryClient.setQueryDefaults(['weekly-review'], { refetchOnWindowFocus: false });

export const asyncStoragePersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: 'WG_QUERY_CACHE',
  // The data without the last failure. An AxiosError carries the Bearer token
  // in its config, and a query has one between two tries as well.
  serialize: (client) =>
    JSON.stringify({
      ...client,
      clientState: {
        ...client.clientState,
        queries: client.clientState.queries.map((query) => ({
          ...query,
          state: { ...query.state, status: 'success', error: null, fetchFailureReason: null },
        })),
      },
    }),
});

/**
 * Query keys allowed into the on-device cache.
 *
 * PersistQueryClientProvider was given no dehydrateOptions filter, so *every*
 * query was written to AsyncStorage in plaintext under WG_QUERY_CACHE with a
 * 24h gcTime — while the tokens protecting the same data sit correctly in
 * SecureStore. AsyncStorage is not encrypted.
 *
 * This is an allowlist, not a blocklist: a new query is private by default and
 * has to be named here to be persisted.
 *
 * What is kept is what the offline experience actually reads on a cold start
 * with no network. What is left out is the free-text and PII-heavy material —
 * status posts, the AI's weekly commentary, board reflections, the profile —
 * which refetches on launch and is not worth holding in the clear.
 *
 * ponytail: the ceiling here is that the persisted subset is still plaintext.
 * Encrypting it properly means a persister backed by expo-secure-store (which
 * has a 2KB per-item limit, so it needs chunking) or SQLCipher — worth it only
 * if the cached goal titles are themselves considered sensitive.
 */
const PERSISTED_QUERY_KEYS = ['dashboard', 'tasks', 'goals', 'mentors'];

export const persistOptions = {
  persister: asyncStoragePersister,
  // A new app version discards the persisted cache instead of restoring up to
  // 24h of data in the previous version's response shapes.
  buster: Constants.expoConfig?.version ?? '',
  dehydrateOptions: {
    // A custom filter replaces TanStack's default (status === 'success'), so it
    // must be re-applied. Without it error and pending queries were persisted
    // too. Restored pending queries refetched protected endpoints on every cold
    // start while signed out. One whose refresh failed still has good data:
    // dropped, a day opened once offline was gone at the next launch.
    shouldDehydrateQuery: (query: Query) =>
      (defaultShouldDehydrateQuery(query) || query.state.data !== undefined) &&
      PERSISTED_QUERY_KEYS.includes(String(query.queryKey[0])),
    // TanStack keeps a paused one, and in the background a change waits for its
    // next try: its last error went to the phone with the Bearer token in it.
    // Answers that have to survive are in the outbox.
    shouldDehydrateMutation: () => false,
  },
};
