import userService from '@/services/UserService';
import ApiService from '@/services/api.service';
import { UserModel } from '@/models';
import { identifyUser } from '@/services/observability';
import { HttpStatusCode } from 'axios';

jest.mock('@/services/api.service', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock('@/helpers', () => ({
  ...jest.requireActual('@/helpers'),
  setUserInStorage: jest.fn().mockResolvedValue(undefined),
  getUserInStorage: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/services/observability', () => ({ identifyUser: jest.fn() }));

const mockedApi = ApiService as jest.Mocked<typeof ApiService>;

// A new user's first session (deck, match, wizard, goal_signed) used to stay
// anonymous until the next cold launch: login() identifies only when a profile
// already exists.
describe('UserService.createProfile', () => {
  beforeEach(() => jest.clearAllMocks());

  const NEW_USER_ID = 42;

  it('identifies the new user by numeric id only', async () => {
    const created = { id: NEW_USER_ID, email: 'new@example.com', firstName: 'New' } as UserModel;
    mockedApi.post.mockResolvedValue({ data: created } as never);

    await userService.createProfile({ email: created.email } as never);

    expect(identifyUser).toHaveBeenCalledTimes(1);
    expect(identifyUser).toHaveBeenCalledWith(NEW_USER_ID);
  });

  it('does not identify when creation fails', async () => {
    mockedApi.post.mockRejectedValue({
      response: { status: HttpStatusCode.BadRequest, data: { message: 'bad' } },
    });
    await expect(userService.createProfile({} as never)).rejects.toThrow('bad');
    expect(identifyUser).not.toHaveBeenCalled();
  });

  // The profile form has no way back, so "already exists" was a dead end.
  const conflict = {
    response: { status: HttpStatusCode.Conflict, data: { message: 'already exists' } },
  };

  it('uses the profile that is already there on a 409', async () => {
    const existing = { id: NEW_USER_ID, personalityId: 'lyra' } as UserModel;
    mockedApi.post.mockRejectedValue(conflict);
    mockedApi.get.mockResolvedValue({ data: existing } as never);
    await expect(userService.createProfile({} as never)).resolves.toBe(existing);
    expect(identifyUser).toHaveBeenCalledWith(NEW_USER_ID);
  });

  it("still fails on a 409 about someone else's profile", async () => {
    mockedApi.post.mockRejectedValue(conflict);
    mockedApi.get.mockRejectedValue({
      response: { status: 404, data: { statusCode: 404, message: 'User not found.' } },
    });
    await expect(userService.createProfile({} as never)).rejects.toThrow('already exists');
    expect(identifyUser).not.toHaveBeenCalled();
  });
});

describe('UserService.updateProfile', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sends only UpdateUserDto fields — never id/role/age (strict ValidationPipe)', async () => {
    const profile = {
      id: 7,
      email: 'saad@example.com',
      firstName: 'Saad',
      lastName: 'Ahmed',
      age: 30,
      role: { id: 1, name: 'user', permissions: [] },
      localtion: { latitude: 0, longitude: 0 },
    } as unknown as UserModel;
    mockedApi.put.mockResolvedValue({ data: profile } as any);

    await userService.updateProfile(profile);

    expect(mockedApi.put).toHaveBeenCalledTimes(1);
    const [url, body] = mockedApi.put.mock.calls[0];
    expect(url).toBe('/users/profile');
    expect(body).toEqual({
      email: 'saad@example.com',
      firstName: 'Saad',
      lastName: 'Ahmed',
    });
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('role');
    expect(body).not.toHaveProperty('age');
  });

  it('omits undefined optional fields instead of sending them as null/undefined', async () => {
    const profile = { email: 'saad@example.com' } as unknown as UserModel;
    mockedApi.put.mockResolvedValue({ data: profile } as any);

    await userService.updateProfile(profile);

    expect(mockedApi.put.mock.calls[0][1]).toEqual({ email: 'saad@example.com' });
  });
});

describe('UserService.deleteAccount', () => {
  beforeEach(() => jest.clearAllMocks());

  it('calls DELETE /users/me', async () => {
    mockedApi.delete.mockResolvedValue({ status: 204 } as any);
    await userService.deleteAccount();
    expect(mockedApi.delete).toHaveBeenCalledWith('/users/me');
  });

  it('treats 404 as already deleted (a timed-out attempt that finished)', async () => {
    mockedApi.delete.mockRejectedValue({ response: { status: 404, data: {} } });
    await expect(userService.deleteAccount()).resolves.toBeUndefined();
  });

  it('rethrows any other failure', async () => {
    mockedApi.delete.mockRejectedValue({ response: { status: 500, data: { message: 'boom' } } });
    await expect(userService.deleteAccount()).rejects.toThrow();
  });
});

// login() opens the app on cached data when the server is down, but only if it
// can see the status — a 5xx wrapped in a plain Error looked like "the server
// said no" and dropped signed-in users on the sign-in screen.
describe('UserService.getProfile', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rethrows a 5xx untouched so callers can see the server is down', async () => {
    const serverError = { isAxiosError: true, response: { status: 500, data: { statusCode: 500 } } };
    mockedApi.get.mockRejectedValue(serverError);
    await expect(userService.getProfile()).rejects.toBe(serverError);
  });

  it('still wraps a 4xx as a plain error', async () => {
    mockedApi.get.mockRejectedValue({
      isAxiosError: true,
      response: { status: 401, data: { statusCode: 401, message: 'Unauthorized' } },
    });
    await expect(userService.getProfile()).rejects.not.toHaveProperty('response');
  });
});
