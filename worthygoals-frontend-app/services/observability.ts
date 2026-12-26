import type * as React from 'react';
import * as Sentry from '@sentry/react-native';
import PostHog from 'posthog-react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PersonalitySlug } from '@/constants/Personalities';
import type { ExplanationReason } from '@/models';

// Both vendors are optional: when the env keys are absent the app must boot
// and run cleanly with no SDK initialized (decision, Jun 12 2026).
const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN ?? '';
const POSTHOG_KEY = process.env.EXPO_PUBLIC_POSTHOG_KEY ?? '';
const IS_PROD = process.env.NODE_ENV === 'production';

// Not gated on __DEV__ on purpose. EAS does not read .env*.local, so a build
// with no `env` block in eas.json ships with every key empty — and the one
// build where that matters is the release build, which is exactly where a
// __DEV__ guard silenced the warning.
{
  const missing: string[] = [];
  if (!SENTRY_DSN)  missing.push('EXPO_PUBLIC_SENTRY_DSN');
  if (!POSTHOG_KEY) missing.push('EXPO_PUBLIC_POSTHOG_KEY');
  if (missing.length) {
    console.warn(
      '[observability] Keys not set — SDK(s) disabled:\n  ' + missing.join('\n  ') +
      '\nLocal builds read .env.local (see .env.local.example); EAS builds read' +
      ' the `env` block in eas.json and EAS environment variables.'
    );
  }
}

export { POSTHOG_KEY };

// Left to itself the SDK picks expo-file-system's old functions, which throw on
// SDK 54, so nothing was saved and every launch was a new user.
// The SDK awaits getItem before it is ready() and before the first event, and
// never awaits setItem, so a storage failure has to end here: a rejected read
// would leave it waiting forever, a rejected write is an uncaught error.
const storage = {
  getItem: (key: string) => AsyncStorage.getItem(key).catch(() => null),
  setItem: (key: string, value: string) => AsyncStorage.setItem(key, value).catch(() => undefined),
};

// One client for the provider (screens, lifecycle) and for track() below,
// which runs outside React. Passing `client` makes the provider skip its own
// option parsing, so lifecycle capture is set here: it records
// "Application Opened" / "Application Became Active" (posthog-rn.d.ts), which
// is what day-2 return is computed from.
export const posthog: PostHog | null = POSTHOG_KEY
  ? new PostHog(POSTHOG_KEY, {
      host: 'https://us.i.posthog.com',
      captureNativeAppLifecycleEvents: true,
      customStorage: storage,
    })
  : null;

type Outcome = 'done' | 'not_done';

/**
 * First-session funnel events and the only properties each may carry: slugs,
 * booleans, counts, durations. Never goal text, reflections, chat or status
 * content, names or emails — free text cannot be typed into these.
 */
export type FunnelEvents = {
  tone_deck_started: undefined;
  tone_deck_completed: { answered: number; hard_count: number; skipped: boolean };
  mentor_matched: { mentor_slug: PersonalitySlug; is_recommended: boolean };
  goal_wizard_started: { from_mentor: boolean; onboarding: boolean };
  goal_draft_received: undefined;
  goal_signed: { has_stake: boolean; has_deadline: boolean; onboarding: boolean };
  task_answered: { outcome: Outcome; is_first: boolean; miss_reason?: ExplanationReason };
  mentor_reaction_shown: { outcome: Outcome; latency_ms: number };
  status_posted: { has_photo: boolean };
};
type FunnelEvent = keyof FunnelEvents;

// Runtime twin of the types above: a caller that spreads a wider object past
// the type check still cannot send a key that is not listed here.
export const ALLOWED_PROPS: { [E in FunnelEvent]: readonly (keyof NonNullable<FunnelEvents[E]>)[] } = {
  tone_deck_started: [],
  tone_deck_completed: ['answered', 'hard_count', 'skipped'],
  mentor_matched: ['mentor_slug', 'is_recommended'],
  goal_wizard_started: ['from_mentor', 'onboarding'],
  goal_draft_received: [],
  goal_signed: ['has_stake', 'has_deadline', 'onboarding'],
  task_answered: ['outcome', 'is_first', 'miss_reason'],
  mentor_reaction_shown: ['outcome', 'latency_ms'],
  status_posted: ['has_photo'],
};

/** Record a funnel event. Silent no-op without a key; never throws. */
export function track<E extends FunnelEvent>(
  event: E,
  ...[props]: FunnelEvents[E] extends undefined ? [] : [FunnelEvents[E]]
): void {
  if (!posthog) return;
  try {
    const allowed: readonly PropertyKey[] = ALLOWED_PROPS[event];
    const entries: [string, string | number | boolean][] = Object.entries(props ?? {});
    const safe = Object.fromEntries(entries.filter(([k]) => allowed.includes(k)));
    posthog.capture(event, safe);
  } catch {
    // Analytics must never break the screen that called it.
  }
}

// ponytail: the "first answer" flag is kept on the phone, one per account, so a
// reinstall or a second phone reports is_first again. PostHog's "first time
// for user" funnel filter is the exact answer if this skews.
const FIRST_ANSWER_KEY = 'wg.analytics.firstTaskAnswered';

// Whose answers these are; identifyUser runs on every sign-in and launch.
let currentUserId: number | null = null;

/** task_answered with is_first filled in from this account's flag. */
export async function trackTaskAnswered(
  props: Omit<FunnelEvents['task_answered'], 'is_first'>,
): Promise<void> {
  if (!posthog) return;
  // Read before the first await: a sign-out can land during it.
  const key = `${FIRST_ANSWER_KEY}.${currentUserId}`;
  try {
    const seen = await AsyncStorage.getItem(key);
    track('task_answered', { ...props, is_first: !seen });
    if (!seen) await AsyncStorage.setItem(key, '1');
  } catch {
    // never throw into the completion flow
  }
}

/** Internal numeric user id only — never email or name. */
export function identifyUser(userId: number): void {
  currentUserId = userId;
  try {
    posthog?.identify(String(userId));
  } catch {
    // never throw into auth
  }
}

// It's still the same install: without these, reset() forgets it and the next
// launch reports "Application Installed" again.
const KEEP_ON_RESET = ['installed_app_build', 'installed_app_version'] as Parameters<
  PostHog['reset']
>[0];

export function resetAnalyticsUser(): void {
  currentUserId = null;
  try {
    posthog?.reset(KEEP_ON_RESET);
  } catch {
    // never throw into auth
  }
}

export function initSentry() {
  if (!SENTRY_DSN) return;
  Sentry.init({
    dsn: SENTRY_DSN,
    enabled: IS_PROD,
    tracesSampleRate: 1.0,
  });
}

// Without a DSN, skip Sentry's wrapper entirely so the root component
// carries no dependency on an uninitialized SDK.
export const SentryWrap: <P extends Record<string, unknown>>(
  component: React.ComponentType<P>,
) => React.ComponentType<P> = SENTRY_DSN
  ? Sentry.wrap
  : (component) => component;
