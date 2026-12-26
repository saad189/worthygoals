/**
 * Guards I1. PersistQueryClientProvider had no dehydrateOptions filter, so
 * every query was written to AsyncStorage in plaintext under WG_QUERY_CACHE
 * with a 24h gcTime — while the tokens protecting the same data sit correctly
 * in SecureStore.
 *
 * The allowlist is the point: a query that is not named is not persisted, so a
 * new one is private by default.
 *
 * Only what has data is persisted, and never the error: an AxiosError's request
 * config holds the Bearer access token.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AxiosError } from 'axios';
import { AppState } from 'react-native';
import { MutationObserver, Query, QueryObserver, dehydrate } from '@tanstack/react-query';
import { asyncStoragePersister, persistOptions, queryClient } from '../queryClient';

const phoneGoes = jest.mocked(AppState.addEventListener).mock.calls[0][1];
// The app's own client: its 24-hour timers would keep jest alive.
const { queries } = queryClient.getDefaultOptions();
queryClient.setDefaultOptions({ queries: { ...queries, gcTime: Infinity } });

const query = (queryKey: readonly unknown[], status = 'success') =>
  ({ queryKey, state: { status } }) as unknown as Query;

const shouldPersist = (key: readonly unknown[], status?: string) =>
  persistOptions.dehydrateOptions.shouldDehydrateQuery(query(key, status));

describe('query cache persistence', () => {
  it.each([[['dashboard']], [['tasks']], [['tasks', 'goal-1']], [['goals']], [['mentors']]])(
    'persists %j — the offline experience reads it on a cold start',
    (key) => {
      expect(shouldPersist(key)).toBe(true);
    },
  );

  it.each([[['status']], [['weekly-review']], [['board']], [['profile']]])(
    'does not persist %j — free-text or PII-heavy, refetched on launch',
    (key) => {
      expect(shouldPersist(key)).toBe(false);
    },
  );

  it('treats an unknown query as private by default', () => {
    expect(shouldPersist(['some-future-feature'])).toBe(false);
  });

  it.each(['error', 'pending'])(
    'does not persist an allowlisted query in %s state with nothing in it',
    (status) => {
      expect(shouldPersist(['dashboard'], status)).toBe(false);
    },
  );
});

// Opened once offline, the day was gone from the phone at the next launch.
it.each([
  ['after a refresh that failed', false],
  ['between two tries', 1],
])('keeps the data and not the error %s', async (_label, retry) => {
  const queryKey = ['dashboard'];
  queryClient.setQueryData(queryKey, { day: 'saved' });
  const offline = new AxiosError('Network Error', 'ERR_NETWORK', {
    headers: { Authorization: 'Bearer secret' },
  } as never);
  void queryClient
    .fetchQuery({ queryKey, queryFn: () => Promise.reject(offline), staleTime: 0, retry })
    .catch(() => undefined);
  await new Promise(setImmediate);
  expect(queryClient.getQueryState(queryKey)?.fetchFailureReason).toBe(offline);

  await asyncStoragePersister.persistClient({
    timestamp: Date.now(),
    buster: '',
    clientState: dehydrate(queryClient, persistOptions.dehydrateOptions),
  });
  queryClient.clear();

  expect(await AsyncStorage.getItem('WG_QUERY_CACHE')).not.toContain('secret');
  const [kept] = (await asyncStoragePersister.restoreClient())!.clientState.queries;
  expect(kept.state).toMatchObject({ data: { day: 'saved' }, status: 'success', error: null });
});

// In the background a change that failed once waits, paused, for its next try.
it('does not save a change that is waiting to be tried again', async () => {
  const offline = new AxiosError('Network Error', 'ERR_NETWORK', {
    headers: { Authorization: 'Bearer secret' },
  } as never);
  const change = new MutationObserver(queryClient, {
    mutationFn: () => Promise.reject(offline),
    retry: 1,
    retryDelay: 0,
    gcTime: Infinity,
  });
  phoneGoes('background');
  void change.mutate().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(queryClient.getMutationCache().getAll()[0].state.isPaused).toBe(true);

  const saved = dehydrate(queryClient, persistOptions.dehydrateOptions);
  phoneGoes('active');
  queryClient.clear();
  expect(saved.mutations).toEqual([]);
});

describe('back from the background', () => {
  const HOUR_MS = 60 * 60_000;

  it.each([
    ['fetches again what is old', 'goals', HOUR_MS, 1],
    ['leaves what is fresh', 'goals', 0, 0],
    ['leaves the weekly review: it costs an AI reply per goal', 'weekly-review', HOUR_MS, 0],
  ])('%s', async (_label, key, age, times) => {
    const queryFn = jest.fn(async () => []);
    queryClient.mount();
    queryClient.setQueryData([key], [], { updatedAt: Date.now() - age });
    const stop = new QueryObserver(queryClient, {
      queryKey: [key],
      queryFn,
      refetchOnMount: false,
    }).subscribe(() => undefined);

    phoneGoes('background');
    phoneGoes('active');
    await new Promise(setImmediate);
    expect(queryFn).toHaveBeenCalledTimes(times);

    stop();
    queryClient.unmount();
    queryClient.clear();
  });
});
