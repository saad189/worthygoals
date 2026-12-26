/**
 * A refresh still in flight when the user signs out must not write the old
 * session back: the next launch would open on the account that just left.
 */
import axios from 'axios';
import Storage from '@/helpers/SecureStorageUtil';
import { ACCESS_TOKEN, REFRESH_TOKEN } from '@/constants';
import { authEmitter } from '@/core';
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

it('leaves no tokens behind when the user signs out while they are being stored', async () => {
  jest.spyOn(axios, 'post').mockImplementation(async () => {
    // The check reads the refresh token just before sign-out removes it.
    jest.mocked(Storage.getItem).mockImplementationOnce(async () => {
      await clearTokens();
      return 'old-refresh';
    });
    // The server sends the same refresh token back.
    return { data: { ...answer.data, refreshToken: 'old-refresh' } };
  });

  await expect(refreshAccessToken()).resolves.toBeNull();
  expect(mockStore.size).toBe(0);
});

it.each([
  ['the same user', 'old-refresh', 1],
  ['the next account', 'next-refresh', 0],
])('a refused refresh signs out only the user it was for: %s', async (_who, stored, logouts) => {
  let refuse!: (reason: unknown) => void;
  jest.spyOn(axios, 'post').mockReturnValue(new Promise((_, r) => (refuse = r)));
  const onLogout = jest.fn();
  authEmitter.on('logout', onLogout);
  const refresh = refreshAccessToken();
  await new Promise(process.nextTick);

  await Storage.setItem(REFRESH_TOKEN, stored);
  refuse(Object.assign(new Error('401'), { isAxiosError: true, response: { status: 401 } }));

  await expect(refresh).resolves.toBeNull();
  authEmitter.off('logout', onLogout);
  expect(onLogout).toHaveBeenCalledTimes(logouts);
});
