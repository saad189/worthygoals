import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import ApiService, { postBeforeSignOut } from './api.service';
import { ROUTE_NAMES } from '@/constants/Routes';

// Mirrors the backend NotificationJobData.kind union (notification-job.types.ts).
type NotificationJobKind =
  | 'morning_setup'
  | 'evening_check_in'
  | 'task_due'
  | 'weekly_review'
  | 're_engage';

const TOKEN_ENDPOINT = '/notifications/token';

// Set once at import: show incoming pushes while the app is foregrounded
// instead of silently dropping them (expo-notifications' default).
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// The Expo push token is stable for the install lifetime, so registering it
// once per app session is enough — guards against a POST on every completion.
// An object, replaced on sign-out, so a registration still in flight then
// can't mark the next user as registered.
let synced: { token: string | null } = { token: null };

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'default',
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

/**
 * Register this device's Expo push token with the backend so the notification
 * engine has somewhere to send. Permission-aware: pass `prompt: false` at login
 * (re-sync silently only if already granted) and `prompt: true` after a value
 * moment — the first task completion — so new users aren't asked cold.
 */
export async function syncPushToken(opts: { prompt: boolean }): Promise<void> {
  // Every caller fires and forgets (`void syncPushToken(...)`), so a failure —
  // no FCM config, offline — was an unhandled rejection. Push is best-effort.
  try {
    await doSyncPushToken(opts);
  } catch (error) {
    if (__DEV__) console.warn('Push token sync failed:', error);
  }
}

async function doSyncPushToken({ prompt }: { prompt: boolean }): Promise<void> {
  const session = synced;
  // Simulators/emulators can't mint a real push token.
  if (!Device.isDevice) return;

  // Before the permission request: on Android 13+ the system prompt is only
  // shown once a notification channel exists.
  await ensureAndroidChannel();

  const current = await Notifications.getPermissionsAsync();
  let status = current.status;
  if (status !== 'granted' && current.canAskAgain && prompt) {
    status = (await Notifications.requestPermissionsAsync()).status;
  }
  if (status !== 'granted') return;

  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ??
    (Constants as any).easConfig?.projectId;
  if (!projectId) return;

  const { data: token } = await Notifications.getExpoPushTokenAsync({
    projectId,
  });
  if (token === session.token) return;

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  await ApiService.post(TOKEN_ENDPOINT, { token, platform: 'expo', timezone });
  session.token = token;
}

/** Deactivate this device's token server-side — call before clearing auth on logout. */
export async function unregisterPushToken(deadline: number): Promise<void> {
  const { token } = synced;
  if (token) {
    try {
      // Body, not path: a token in the URL lands in every access log.
      await postBeforeSignOut(`${TOKEN_ENDPOINT}/unregister`, deadline, { token });
    } catch {
      // Best-effort: a failed unregister just means the token expires naturally.
    }
  }
  // Even with no token yet: a registration may still be in flight.
  forgetPushToken();
}

/** Local half of the above, for a deleted account: its token rows are already
 *  gone, but the next account on this device still has to register. */
export function forgetPushToken(): void {
  synced = { token: null };
}

// Map a notification's `kind` (backend sets data.kind) to an in-app route so a
// tap lands somewhere useful. Param-taking screens (e.g. weekly review) fall
// through to home to avoid a paramless crash.
export function routeForNotification(
  data: { kind?: NotificationJobKind } | undefined,
): string {
  const home = `/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.HOME_SCREEN}`;
  switch (data?.kind) {
    // The Sunday push is about the review — it used to land on today.
    case 'weekly_review':
      return `/${ROUTE_NAMES.REVIEW.self}/${ROUTE_NAMES.REVIEW.REVIEW_SCREEN}`;
    // "A task is waiting": today's Up next is one tap from answering it.
    case 'task_due':
    default:
      return home;
  }
}
