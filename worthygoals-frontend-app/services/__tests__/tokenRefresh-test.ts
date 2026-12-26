/**
 * A refresh still in flight when the user signs out must not write the old
 * session back: the next launch would open on the account that just left.
 */
import axios from 'axios';
import Storage from '@/helpers/SecureStorageUtil';
import { ACCESS_TOKEN, REFRESH_TOKEN } from '@/constants';
import { clearTokens } from '@/helpers';
import { refreshAccessToken } from '../api.service';

const mockStore = new Map<string, unknown>();
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: unknown) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));

const jwt = `h.${Buffer.from('{"username":"u"}').toString('base64')}.s`;
const answer = {
  data: { accessToken: 'new-access', refreshToken: 'new-refresh', idToken: 'new-id' },
};

beforeEach(async () => {
  mockStore.clear();
  await Storage.setItem(ACCESS_TOKEN, jwt);
  await Storage.setItem(REFRESH_TOKEN, 'old-refresh');
});
afterEach(() => jest.restoreAllMocks());

it('stores the new tokens, asking the server once for concurrent callers', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue(answer);
  await expect(
    Promise.all([refreshAccessToken(), refreshAccessToken()]),
  ).resolves.toEqual(['new-access', 'new-access']);
  expect(post).toHaveBeenCalledTimes(1);
  expect(mockStore.get(ACCESS_TOKEN)).toBe('new-access');
});

it('discards the answer when the user signed out meanwhile', async () => {
  let finish!: (value: unknown) => void;
  jest.spyOn(axios, 'post').mockReturnValue(new Promise((r) => (finish = r)));
  const refresh = refreshAccessToken();
  await new Promise(process.nextTick);

  await clearTokens();
  finish(answer);

  await expect(refresh).resolves.toBeNull();
  expect(mockStore.size).toBe(0);
});
