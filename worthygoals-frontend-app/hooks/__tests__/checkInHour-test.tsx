/**
 * The check-in time on the two screens that change it. The screens, the hook,
 * the profile query and the user service are real; the API and the phone's
 * storage are faked.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ApiService from '@/services/api.service';
import { formatHour, setUserInStorage } from '@/helpers';
import MeScreen from '@/app/(tabs)/me-screen';
import GoalProposeScreen from '@/app/goal/goal-propose-screen';

// The phone's own settings; Jest has no native module for them.
let mockPhone: Record<string, boolean> = {};
jest.mock('react-native/Libraries/Settings/Settings', () => ({
  __esModule: true,
  default: { get: (key: string) => mockPhone[key] },
}));
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useNavigation: () => ({ navigate: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  usePreventRemove: () => undefined, // needs a real screen; goal-wizard-back-test has one
}));
jest.mock('@react-native-community/datetimepicker', () => () => null);
jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: { get: jest.fn(), put: jest.fn(), post: jest.fn() },
}));
jest.mock('@/services/observability', () => ({ identifyUser: jest.fn(), track: jest.fn() }));
jest.mock('@/helpers', () => ({
  ...jest.requireActual('@/helpers'),
  setUserInStorage: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ logout: jest.fn() }) }));
jest.mock('@/hooks/useGoals', () => ({ useGoals: () => ({ goals: [] }) }));
jest.mock('@/hooks/useMentors', () => ({ useMentors: () => ({ mentors: [] }) }));
const mockShowError = jest.fn();
jest.mock('@/hooks/useToastNotification', () => ({
  useToast: () => ({ showErrorMessage: mockShowError }),
}));

const get = ApiService.get as jest.Mock;
const put = ApiService.put as jest.Mock;
const ME = { id: 1, email: 'a@example.com', personalityId: 'lyra', checkInHour: 20 };

let queryClient: QueryClient;
const show = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);

/** React Query tells the screen on the next timer. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));

/** Holds the PUT until the test answers it. */
const holdPut = () => {
  let answer!: { resolve: (v: unknown) => void; reject: (e: unknown) => void };
  put.mockImplementationOnce(
    () => new Promise((resolve, reject) => (answer = { resolve, reject })),
  );
  return {
    save: (profile: object) => {
      answer.resolve({ data: profile });
      return settle();
    },
    fail: () => {
      answer.reject(new Error('offline'));
      return settle();
    },
  };
};
const pick = async (row: RegExp, hour: string) => {
  fireEvent.press(await screen.findByRole('button', { name: row, expanded: false }));
  fireEvent.press(screen.getByRole('button', { name: hour }));
  await settle();
};

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  get.mockResolvedValue({ data: ME });
});
afterEach(() => queryClient.clear());

describe('formatHour', () => {
  afterEach(() => {
    mockPhone = {};
  });

  it('writes a whole hour the way the phone does', () => {
    const plain = (hour: number) => formatHour(hour).replace(/\s/, ' ');
    expect(plain(20)).toBe('8 PM');
    // The 24-hour switch, which the language alone does not show.
    mockPhone = { AppleICUForce24HourTime: true };
    expect(plain(20)).toBe('20:00');
  });
});

describe('me', () => {
  it('shows a new time at once, saves it and keeps it for an offline restart', async () => {
    const request = holdPut();
    show(<MeScreen />);
    await pick(/^check-in: 8.PM$/, '6 PM');

    expect(screen.getByRole('button', { name: /^check-in: 6.PM$/ })).toBeTruthy();
    expect(put).toHaveBeenCalledWith('/users/profile', { checkInHour: 18 });

    const saved = { ...ME, checkInHour: 18 };
    await request.save(saved);
    expect(queryClient.getQueryData(['profile'])).toEqual(saved);
    expect(setUserInStorage).toHaveBeenLastCalledWith(saved);
  });

  it('goes back to the saved time and says so when it fails', async () => {
    const request = holdPut();
    show(<MeScreen />);
    await pick(/^check-in: 8.PM$/, '6 PM');
    await request.fail();

    expect(await screen.findByRole('button', { name: /^check-in: 8.PM$/ })).toBeTruthy();
    expect(mockShowError).toHaveBeenCalledWith("Couldn't save the time. Try again.");
  });

  it('marks the chosen hour for a screen reader', async () => {
    show(<MeScreen />);
    fireEvent.press(await screen.findByRole('button', { name: /^check-in/ }));
    expect(screen.getByRole('button', { name: '8 PM', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: '5 PM', selected: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '11 PM' })).toBeNull();
  });

  it("drops an answer that arrives in the next person's session", async () => {
    const request = holdPut();
    const app = show(<MeScreen />);
    await pick(/^check-in: 8.PM$/, '6 PM');

    // What useAuth does at sign-out, then the next profile.
    app.unmount();
    queryClient.clear();
    const next = { ...ME, id: 2, checkInHour: 21 };
    queryClient.setQueryData(['profile'], next);
    (setUserInStorage as jest.Mock).mockClear();
    await request.save({ ...ME, checkInHour: 18 });

    expect(queryClient.getQueryData(['profile'])).toEqual(next);
    expect(setUserInStorage).not.toHaveBeenCalled();
  });
});

describe('the first goal', () => {
  const LINE = /^Lyra checks in at 8.PM, if notifications are on\. Change$/;

  it('names the mentor and the time, and changes it there', async () => {
    mockParams = { raw: 'Read', skip: 'true', onboarding: 'true' };
    put.mockResolvedValue({ data: { ...ME, checkInHour: 22 } });
    show(<GoalProposeScreen />);
    await pick(LINE, '10 PM');
    await waitFor(() =>
      expect(screen.getByText(/^Lyra checks in at 10.PM, if notifications are on\.$/)).toBeTruthy(),
    );
    expect(put).toHaveBeenCalledWith('/users/profile', { checkInHour: 22 });
  });

  it('says nothing on a later goal', async () => {
    mockParams = { raw: 'Read', skip: 'true' };
    show(<GoalProposeScreen />);
    await settle();
    expect(screen.queryByText(/checks in at/)).toBeNull();
  });
});
