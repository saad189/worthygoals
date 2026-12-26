/**
 * Guards A3: a refused location permission must never close the app, loop a
 * modal, or throw. The only live caller is the mandatory profile step, which
 * has no back affordance.
 */
import { BackHandler } from 'react-native';
import * as Location from 'expo-location';

import { getUserLocaltionLocal } from '../LocationUtil';

jest.mock('expo-location', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
  Accuracy: { High: 4 },
  requestForegroundPermissionsAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));

const mockLocation = Location as jest.Mocked<typeof Location>;

describe('getUserLocaltionLocal', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['denied, can ask again', { status: 'denied', canAskAgain: true }],
    ['denied permanently', { status: 'denied', canAskAgain: false }],
  ])('returns null and never exits the app when %s', async (_label, perm) => {
    const exitApp = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => true);
    mockLocation.requestForegroundPermissionsAsync.mockResolvedValue(perm as never);

    await expect(getUserLocaltionLocal()).resolves.toBeNull();
    expect(exitApp).not.toHaveBeenCalled();
    expect(mockLocation.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it('returns null rather than throwing when the position lookup fails', async () => {
    mockLocation.requestForegroundPermissionsAsync.mockResolvedValue({
      status: 'granted',
    } as never);
    mockLocation.getCurrentPositionAsync.mockRejectedValue(new Error('GPS unavailable'));

    await expect(getUserLocaltionLocal()).resolves.toBeNull();
  });

  // "Continue" on the profile form span for 10-12 seconds on this.
  it('gives up after a few seconds when no fix is available', async () => {
    jest.useFakeTimers();
    mockLocation.requestForegroundPermissionsAsync.mockResolvedValue({
      status: 'granted',
    } as never);
    mockLocation.getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    const settled = jest.fn();
    getUserLocaltionLocal().then(settled);

    await jest.advanceTimersByTimeAsync(3000);
    expect(settled).toHaveBeenCalledWith(null);
    jest.useRealTimers();
  });

  it('uses the last known position without waiting for a new one', async () => {
    mockLocation.requestForegroundPermissionsAsync.mockResolvedValue({
      status: 'granted',
    } as never);
    mockLocation.getLastKnownPositionAsync.mockResolvedValueOnce({
      coords: { latitude: 1, longitude: 2 },
    } as never);
    await expect(getUserLocaltionLocal()).resolves.toEqual({ latitude: 1, longitude: 2 });
    expect(mockLocation.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it('returns coordinates when permission is granted', async () => {
    mockLocation.requestForegroundPermissionsAsync.mockResolvedValue({
      status: 'granted',
    } as never);
    mockLocation.getCurrentPositionAsync.mockResolvedValue({
      coords: { latitude: 51.5, longitude: -0.12 },
    } as never);

    await expect(getUserLocaltionLocal()).resolves.toEqual({
      latitude: 51.5,
      longitude: -0.12,
    });
  });
});
