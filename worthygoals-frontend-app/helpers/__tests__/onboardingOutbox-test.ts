import { AxiosError, AxiosHeaders, HttpStatusCode } from 'axios';
/**
 * Guards D2(b): a failed onboarding sync must be queued for retry, not
 * swallowed. It previously claimed it would be "re-synced next time the
 * profile is updated" — updateOnboarding's only caller was that same line.
 *
 * Only the HTTP layer is mocked: the drain goes through the real
 * userService.updateOnboarding. Mocking UserService itself hid that it wrapped
 * every failure in a plain Error, which isRetryable() reads as permanent — so
 * offline, the first drain dropped the user's tone and mentor.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import ApiService from '@/services/api.service';
import { onboardingService } from '@/services/onboarding.service';
import * as stored from '../UserInStorageUtil';
import { drainOutbox, enqueueOnboarding } from '../taskOutbox';

jest.mock('@/services/tasks.service', () => ({ tasksService: {} }));
jest.mock('@/services/observability', () => ({ identifyUser: jest.fn() }));
jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: { put: jest.fn() },
}));

const mockApi = ApiService as jest.Mocked<typeof ApiService>;
const CHOICE = { tone: 'firm', personalityId: 'goggs' };

const offline = () => new AxiosError('Network Error', 'ERR_NETWORK');
const rejected = (status: number) =>
  new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: { statusCode: status, message: 'nope' },
  });

describe('onboarding outbox', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  // Offline the app shows the stored profile: me said "No mentor yet" to someone
  // who had just picked one.
  it('puts the choice in the stored profile when it could not be sent', async () => {
    jest.spyOn(stored, 'getUserInStorage').mockResolvedValue({ id: 7, tone: null } as never);
    const keep = jest.spyOn(stored, 'setUserInStorage').mockResolvedValue(undefined);
    mockApi.put.mockRejectedValue(offline());

    await onboardingService.save({ tone: 'firm', mentorSlug: 'goggs' });

    expect(keep).toHaveBeenCalledWith({ id: 7, ...CHOICE });
  });

  it('retries a queued onboarding sync on the next drain', async () => {
    mockApi.put.mockResolvedValue({ data: {} } as never);

    await enqueueOnboarding(CHOICE);
    const synced = await drainOutbox();

    expect(synced).toBe(1);
    expect(mockApi.put).toHaveBeenCalledWith('/users/profile', CHOICE);
  });

  it.each([
    ['offline', offline()],
    ['a 5xx', rejected(HttpStatusCode.ServiceUnavailable)],
  ])('keeps the entry queued while the sync fails (%s)', async (_label, err) => {
    mockApi.put.mockRejectedValue(err);

    await enqueueOnboarding(CHOICE);
    expect(await drainOutbox()).toBe(0);

    // Still there for the next foreground.
    mockApi.put.mockResolvedValue({ data: {} } as never);
    expect(await drainOutbox()).toBe(1);
  });

  it('drops the entry when the server rejects it for good (4xx)', async () => {
    mockApi.put.mockRejectedValue(rejected(HttpStatusCode.BadRequest));

    await enqueueOnboarding(CHOICE);
    expect(await drainOutbox()).toBe(1);

    mockApi.put.mockResolvedValue({ data: {} } as never);
    expect(await drainOutbox()).toBe(0);
    expect(mockApi.put).toHaveBeenCalledTimes(1);
  });

  it('keeps only the latest choice', async () => {
    mockApi.put.mockResolvedValue({ data: {} } as never);

    await enqueueOnboarding({ tone: 'soft', personalityId: 'lyra' });
    await enqueueOnboarding(CHOICE);
    await drainOutbox();

    expect(mockApi.put).toHaveBeenCalledTimes(1);
    expect(mockApi.put).toHaveBeenCalledWith('/users/profile', CHOICE);
  });
});
