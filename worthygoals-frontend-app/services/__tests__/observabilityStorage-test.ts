/**
 * Dec 26 QA: posthog-react-native saved through expo-file-system functions that
 * throw on SDK 54, so every launch was a new anonymous person and another
 * "Application Installed", and every write an uncaught promise error. Runs the
 * real PostHog class; fetch is fake, so nothing leaves the machine.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockLegacyRead = jest.fn();
const mockLegacyWrite = jest.fn();
jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///docs/',
  readAsStringAsync: async (...args: unknown[]) => {
    mockLegacyRead(...args);
    throw new Error('Method readAsStringAsync imported from "expo-file-system" is deprecated.');
  },
  writeAsStringAsync: async (...args: unknown[]) => {
    mockLegacyWrite(...args);
    throw new Error('Method writeAsStringAsync imported from "expo-file-system" is deprecated.');
  },
}));
jest.mock('expo-application', () => ({
  applicationName: 'Worthy Goals',
  applicationId: 'com.test',
  nativeApplicationVersion: '1.0.0',
  nativeBuildVersion: '1',
}));

type Obs = typeof import('../observability');

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** A fresh module registry is a fresh launch; AsyncStorage outlives it. */
const launch = async () => {
  let obs!: Obs;
  jest.isolateModules(() => {
    jest.doMock('@react-native-async-storage/async-storage', () => AsyncStorage);
    obs = require('../observability');
  });
  const { posthog } = obs;
  if (!posthog) throw new Error('no client');
  const events: string[] = [];
  posthog.on('capture', (e: { event: string }) => events.push(e.event));
  await posthog.ready();
  await settle();
  return { ...obs, posthog, events };
};

const mockFetch = jest.fn(async () => ({
  status: 200,
  text: async () => '{}',
  json: async () => ({}),
}));
const realFetch = global.fetch;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  process.env.EXPO_PUBLIC_POSTHOG_KEY = 'phc_test';
  global.fetch = mockFetch as unknown as typeof fetch;
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
  delete process.env.EXPO_PUBLIC_POSTHOG_KEY;
});

it('is the same person on the second launch, and installs once', async () => {
  const first = await launch();
  const id = first.posthog.getAnonymousId();
  await settle();
  expect(first.events).toContain('Application Installed');
  // The SDK's own one-time look for its old native files, which it catches.
  // Nothing is saved there, and later launches don't look again.
  mockLegacyRead.mockClear();

  const second = await launch();

  expect(second.posthog.getAnonymousId()).toBe(id);
  expect(second.events).not.toContain('Application Installed');
  expect(mockLegacyRead).not.toHaveBeenCalled();
  expect(mockLegacyWrite).not.toHaveBeenCalled();
  expect(mockFetch).toHaveBeenCalled(); // the SDK's requests end at the fake
});

it('signing out starts a new person, not a new install', async () => {
  const first = await launch();
  first.identifyUser(42);
  first.resetAnalyticsUser();
  await settle();

  const second = await launch();

  expect(second.posthog.getDistinctId()).not.toBe('42');
  expect(second.events).not.toContain('Application Installed');
});

it('starts without its saved state when the phone cannot read or write it', async () => {
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
  const setItem = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('full'));

  const { posthog } = await launch();

  expect(posthog.getAnonymousId()).toBeTruthy();
  setItem.mockRestore();
});
