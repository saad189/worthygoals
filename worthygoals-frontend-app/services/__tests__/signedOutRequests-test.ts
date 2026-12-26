/**
 * After sign-out the last screen renders once more over an emptied cache and
 * asks for its data again. Without a session that must not reach the server.
 */
import axios, { AxiosAdapter } from 'axios';

import { ACCESS_TOKEN } from '@/constants';
import type ApiServiceType from '../api.service';

const mockStore = new Map<string, unknown>();
jest.mock('@/helpers/SecureStorageUtil', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: unknown) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));

const network = jest.fn<ReturnType<AxiosAdapter>, Parameters<AxiosAdapter>>(async (config) => ({
  data: 'ok',
  status: 200,
  statusText: '',
  headers: {},
  config,
}));
// The client copies the defaults when its module loads.
axios.defaults.adapter = network;
const ApiService: typeof ApiServiceType = require('../api.service').default;

const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = `h.${Buffer.from(JSON.stringify({ exp })).toString('base64')}.s`;

beforeEach(() => {
  mockStore.clear();
  network.mockClear();
});

it('answers 401 itself when signed out, and asks again once signed in', async () => {
  await expect(ApiService.get('/users/profile')).rejects.toMatchObject({
    isAxiosError: true,
    response: { status: 401 },
  });
  expect(network).not.toHaveBeenCalled();

  mockStore.set(ACCESS_TOKEN, jwt);
  await expect(ApiService.get('/users/profile')).resolves.toMatchObject({ data: 'ok' });
});

it('lets the sign-in and sign-up calls through', async () => {
  await ApiService.post('/auth/login', {});
  expect(network).toHaveBeenCalledTimes(1);
});
