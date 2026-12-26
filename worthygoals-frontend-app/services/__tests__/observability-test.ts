/**
 * The funnel helper: a silent no-op without a key, never throws into the UI,
 * and sends only allow-listed properties (no free text can reach PostHog).
 * PostHog is mocked — no real event is sent.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockCapture = jest.fn();
const mockIdentify = jest.fn();
const mockReset = jest.fn();
const mockCtor = jest.fn();

jest.mock('posthog-react-native', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((...args: unknown[]) => {
    mockCtor(...args);
    return { capture: mockCapture, identify: mockIdentify, reset: mockReset };
  }),
}));

const USER_ID = 42;
const LATENCY_MS = 1200;

type Obs = typeof import('../observability');

const load = (key: string): Obs => {
  process.env.EXPO_PUBLIC_POSTHOG_KEY = key;
  let mod!: Obs;
  jest.isolateModules(() => {
    mod = require('../observability');
  });
  return mod;
};

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await AsyncStorage.clear();
});

afterAll(() => {
  delete process.env.EXPO_PUBLIC_POSTHOG_KEY;
});

describe('without a key', () => {
  it('creates no client and every call is a silent no-op', async () => {
    const obs = load('');
    expect(obs.posthog).toBeNull();
    expect(() => {
      obs.track('tone_deck_started');
      obs.track('status_posted', { has_photo: true });
      obs.identifyUser(USER_ID);
      obs.resetAnalyticsUser();
    }).not.toThrow();
    await obs.trackTaskAnswered({ outcome: 'done' });
    expect(mockCtor).not.toHaveBeenCalled();
    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('with a key', () => {
  it('creates one client with app lifecycle capture on (Application Opened → D2 return)', () => {
    load('phc_test');
    expect(mockCtor).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({ captureNativeAppLifecycleEvents: true }),
    );
  });

  it('captures the event with its allow-listed properties', () => {
    const obs = load('phc_test');
    obs.track('mentor_reaction_shown', { outcome: 'done', latency_ms: LATENCY_MS });
    expect(mockCapture).toHaveBeenCalledWith('mentor_reaction_shown', {
      outcome: 'done',
      latency_ms: LATENCY_MS,
    });
  });

  it('drops any property outside the allow-list, even one smuggled past the type', () => {
    const obs = load('phc_test');
    const wider = { has_photo: true, text: 'my private status', email: 'a@b.co' };
    obs.track('status_posted', wider);
    expect(mockCapture).toHaveBeenCalledWith('status_posted', { has_photo: true });
  });

  it('sends the onboarding flag on goal_wizard_started and goal_signed', () => {
    const obs = load('phc_test');
    obs.track('goal_wizard_started', { from_mentor: false, onboarding: true });
    obs.track('goal_signed', { has_stake: false, has_deadline: true, onboarding: true });
    expect(mockCapture.mock.calls).toEqual([
      ['goal_wizard_started', { from_mentor: false, onboarding: true }],
      ['goal_signed', { has_stake: false, has_deadline: true, onboarding: true }],
    ]);
  });

  it('never throws when the SDK does', () => {
    const obs = load('phc_test');
    mockCapture.mockImplementationOnce(() => {
      throw new Error('sdk down');
    });
    mockIdentify.mockImplementationOnce(() => {
      throw new Error('sdk down');
    });
    expect(() => obs.track('goal_draft_received')).not.toThrow();
    expect(() => obs.identifyUser(1)).not.toThrow();
  });

  it('identifies by the numeric id only, with no person properties', () => {
    const obs = load('phc_test');
    obs.identifyUser(USER_ID);
    expect(mockIdentify).toHaveBeenCalledWith(String(USER_ID));
    obs.resetAnalyticsUser();
    expect(mockReset).toHaveBeenCalled();
  });

  it('marks only the first answered task as is_first', async () => {
    const obs = load('phc_test');
    await obs.trackTaskAnswered({ outcome: 'not_done', miss_reason: 'forgot' });
    await obs.trackTaskAnswered({ outcome: 'done' });
    expect(mockCapture.mock.calls).toEqual([
      ['task_answered', { outcome: 'not_done', miss_reason: 'forgot', is_first: true }],
      ['task_answered', { outcome: 'done', is_first: false }],
    ]);
  });

  it('reports a first answer once per account, not once per phone', async () => {
    const obs = load('phc_test');
    const answerAs = async (userId: number) => {
      obs.identifyUser(userId);
      await obs.trackTaskAnswered({ outcome: 'done' });
      obs.resetAnalyticsUser();
    };
    await answerAs(USER_ID);
    await answerAs(USER_ID + 1);
    await answerAs(USER_ID); // signed back in: already had a first answer
    expect(mockCapture.mock.calls.map(([, props]) => props.is_first)).toEqual([true, true, false]);
  });
});

// Type-level allow-list, enforced by `tsc --noEmit` (pre-commit): each line
// must fail to compile. Never executed.
export function typeAllowList(obs: Obs) {
  // @ts-expect-error free text is not a property of any event
  obs.track('status_posted', { has_photo: true, text: 'hello' });
  // @ts-expect-error mentor_slug is a known slug, not any string
  obs.track('mentor_matched', { mentor_slug: 'Jane Doe', is_recommended: true });
  // @ts-expect-error unknown event
  obs.track('goal_text_entered', {});
  // @ts-expect-error events with no properties take none
  obs.track('tone_deck_started', { goal: 'run a 5k' });
}
