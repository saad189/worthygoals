import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import { tasksService } from '@/services/tasks.service';
import userService from '@/services/UserService';
import { CompleteTaskPayload, ExplainTaskPayload } from '@/models';

const OUTBOX_KEY = 'wg_task_outbox';

/** What the user is told when their answer goes in the queue, online or not. */
export const ANSWER_QUEUED = "Your answer is saved on this phone. It'll be sent as soon as it can be.";

type OutboxEntry =
  | { type: 'complete'; taskId: string; payload: CompleteTaskPayload; queuedAt: number }
  | { type: 'explain'; taskId: string; payload: ExplainTaskPayload; queuedAt: number }
  // Onboarding rides the same queue rather than growing a second one: it needs
  // exactly the same "retry on next launch or foreground" behaviour, which
  // useOutboxDrain already provides.
  | {
      type: 'onboarding';
      choice: { tone?: string; personalityId?: string };
      queuedAt: number;
    };

/**
 * Refused because of the session or the rate limit, not the entry, so every
 * other entry would be refused too. A 401 gets here when the token refresh
 * itself failed on the network or a 5xx; a session that is really over signs
 * the user out, which clears the queue.
 */
function isRefusedForNow(err: unknown): boolean {
  return axios.isAxiosError(err) && [401, 429].includes(err.response?.status ?? 0);
}

/**
 * Worth queueing for later: the request never got an answer, the server
 * failed or timed out, or it said "not now". Any other 4xx is an answer —
 * replaying it can only get the same one, and used to sit in the queue
 * forever, re-sent on every foreground.
 */
export function isRetryable(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = err.response?.status;
  return status === undefined || status >= 500 || status === 408 || isRefusedForNow(err);
}

// Every read-modify-write of the queue runs through this chain. drainOutbox
// read the queue, awaited the network, then wrote back what was left — so an
// entry enqueued meanwhile was overwritten and lost.
let lock: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

/**
 * When the queue was last cleared. A request still in flight at sign-out can
 * fail afterwards; its answer belongs to the user who left, so it isn't queued.
 */
let clearedAt = 0;

/** When the crisis words for a late answer were last put on screen. */
let helpShownAt = 0;
/** Android shows one alert at a time: a later one takes this one's place. */
export const isHelpShownSince = (time: number) => helpShownAt >= time;

/** Called on sign-out: the queue holds the previous user's reflections and
 * onboarding choice, and would otherwise replay them under the next user. */
export function clearOutbox(): Promise<void> {
  clearedAt = Date.now();
  return withLock(() => AsyncStorage.removeItem(OUTBOX_KEY));
}

async function readQueue(): Promise<OutboxEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

async function writeQueue(queue: OutboxEntry[]): Promise<void> {
  await AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(queue));
}

/**
 * `answeredAt` is when the user tapped, not when the request gave up. False when
 * the user has signed out since, and nothing was kept.
 */
export function enqueueComplete(
  taskId: string,
  payload: CompleteTaskPayload,
  answeredAt = Date.now(),
): Promise<boolean> {
  return withLock(async () => {
    if (answeredAt < clearedAt) return false;
    const queue = await readQueue();
    queue.push({ type: 'complete', taskId, payload, queuedAt: answeredAt });
    await writeQueue(queue);
    return true;
  });
}

export function enqueueExplain(
  taskId: string,
  payload: ExplainTaskPayload,
  answeredAt = Date.now(),
): Promise<boolean> {
  return withLock(async () => {
    if (answeredAt < clearedAt) return false;
    const queue = await readQueue();
    queue.push({ type: 'explain', taskId, payload, queuedAt: answeredAt });
    await writeQueue(queue);
    return true;
  });
}

/**
 * What each answer in the queue makes of its task, and the time it is sent
 * with. Not behind the lock: a drain holds that for as long as the mentors take
 * to reply.
 */
export async function queuedAnswers() {
  return (await readQueue()).flatMap((e) =>
    e.type === 'onboarding'
      ? []
      : [
          {
            taskId: e.taskId,
            status: e.type === 'complete' ? ('completed' as const) : ('skipped' as const),
            answeredAt: e.payload.answeredAt ?? e.queuedAt,
          },
        ],
  );
}

/**
 * Queues the onboarding choice for retry when the immediate sync fails.
 *
 * onboarding.service wrote ONBOARDING_COMPLETE before this sync and swallowed
 * any failure with "re-synced next time the profile is updated" — but
 * updateOnboarding's only caller was that line, so no re-sync existed. The
 * user's tone and matched mentor silently never reached the backend, and the
 * weekly review fell back to Marcus for the life of the goal.
 */
export function enqueueOnboarding(choice: {
  tone?: string;
  personalityId?: string;
}): Promise<void> {
  return withLock(async () => {
    const queue = await readQueue();
    // Only the latest choice matters.
    const withoutPrior: OutboxEntry[] = queue.filter(
      (e) => e.type !== 'onboarding',
    );
    withoutPrior.push({ type: 'onboarding', choice, queuedAt: Date.now() });
    await writeQueue(withoutPrior);
  });
}

/**
 * Drains the outbox — wired to app start + foreground via useOutboxDrain.
 * Returns the number of entries the server settled, so callers refetch only
 * when something changed. One it refused counts: its tick has to go.
 */
export async function drainOutbox(): Promise<number> {
  // Held for the whole drain: enqueues wait for it rather than racing it.
  return withLock(async () => {
    const queue = await readQueue();
    if (!queue.length) return 0;

    const remaining: OutboxEntry[] = [];
    let settled = 0;
    let resources: string | undefined;
    for (const [i, entry] of queue.entries()) {
      // The day the user answered is the day it counts for, not the day the
      // phone got back online. Live requests leave it to the server's clock.
      // A payload that names its own time (a task from an earlier day) keeps it.
      const answeredAt = new Date(entry.queuedAt).toISOString();
      try {
        if (entry.type === 'complete') {
          const reply = await tasksService.complete(entry.taskId, { answeredAt, ...entry.payload });
          if (reply?.safetyFlag) resources = reply.mentorReaction;
        } else if (entry.type === 'explain') {
          const reply = await tasksService.explain(entry.taskId, { answeredAt, ...entry.payload });
          if (reply?.safetyFlag) resources = reply.mentorReaction;
        } else {
          await userService.updateOnboarding(entry.choice);
        }
        settled += 1;
      } catch (err) {
        if (isRefusedForNow(err)) {
          // Asking for the rest now is pointless: keep them for the next drain.
          remaining.push(...queue.slice(i));
          break;
        } else if (isRetryable(err)) {
          remaining.push(entry);
        } else {
          // A 409: the server has it. Any other 4xx: rejected for good. Drop it.
          settled += 1;
        }
      }
    }
    await writeQueue(remaining);
    // The mentor's reaction to a late answer is dropped, but not this: the sheet
    // it was written in closed offline, before anyone had read the words.
    if (resources) {
      helpShownAt = Date.now();
      Alert.alert('You matter more than any goal', resources);
    }
    return settled;
  });
}
