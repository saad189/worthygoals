/* eslint-disable no-undef */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// expo-notifications auto-registers a native token listener at import, which
// leaks a handle in Jest and warns about Expo Go. Stub the surface we use.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'undetermined', canAskAgain: true }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'undetermined' }),
  getExpoPushTokenAsync: jest.fn().mockResolvedValue({ data: 'ExponentPushToken[test]' }),
  setNotificationChannelAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
  AndroidImportance: { DEFAULT: 3 },
}));
jest.mock('expo-device', () => ({ isDevice: false }));

// The phone's own settings (formatHour's 24-hour switch): no native module here.
jest.mock('react-native/Libraries/Settings/Settings', () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));

// The sheet's own scroll view needs the worklets plugin, which jest doesn't run
// on this library. The rest of the library stays real.
jest.mock('@gorhom/bottom-sheet', () => {
  const actual = jest.requireActual('@gorhom/bottom-sheet');
  return {
    ...actual,
    __esModule: true,
    default: actual.default,
    BottomSheetScrollView: require('react-native').ScrollView,
  };
});
