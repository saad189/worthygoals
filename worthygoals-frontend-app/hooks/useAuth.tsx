// AuthContext.tsx
import React, {
  createContext,
  useState,
  useEffect,
  useContext,
  useRef,
} from "react";
import { isCancel } from "axios";
import Storage from "@/helpers/SecureStorageUtil";
import { ID_TOKEN, ROUTE_NAMES, UNANSWERED_GOAL, USER_LOCATION } from "@/constants";
import { clearTokens, decodeJwtToken } from "@/helpers";

import { authEmitter } from "@/core";
import { asyncStoragePersister, queryClient } from "@/core/queryClient";
import onboardingService from "@/services/onboarding.service";
import { LocationCoordinates, UserModel } from "@/models";
import { router } from "expo-router";
import authService from "@/services/AuthService";
import userService from "@/services/UserService";
import { forgetPushToken, syncPushToken, unregisterPushToken } from "@/services/push.service";
import { useToast } from "./useToastNotification";
import { resetTimezoneSync } from "./useTimezoneSync";
import { clearOutbox } from "@/helpers/taskOutbox";
import { removeCachedData } from "@/helpers/CacheUtil";
import { getUserInStorage } from "@/helpers/UserInStorageUtil";
import { identifyUser, resetAnalyticsUser } from "@/services/observability";

/** Sign-out waits this long for the server at most: both calls, a refresh included. */
const SIGN_OUT_LIMIT_MS = 3_000;

interface LogoutOptions {
  accountDeleted?: boolean;
  sessionEnded?: boolean;
}

interface AuthContextProps {
  isAuthenticated: boolean;
  login: (email: string) => Promise<void>;
  /** `accountDeleted`: the account no longer exists server-side — skip the
   *  server calls and say so instead of "Signed out.".
   *  `sessionEnded`: the server refused the session; the user didn't ask. It
   *  would refuse the server calls too, so they are skipped. */
  logout: (options?: LogoutOptions) => Promise<void>;
  setAuthenticated: (value: boolean) => void;
  userProfile: Partial<UserModel> | null;
  userLocation?: LocationCoordinates;
  setUserProfile: (value: Partial<UserModel>) => void;
  checkAuth: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextProps | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [userProfile, setUserProfile] = useState<Partial<UserModel> | null>(
    null
  );
  const { showInfoMessage, showErrorMessage } = useToast();
  const loggingOut = useRef(false);

  // Create a custom Navigator that will be used throughout the app, so that it checks for routes and roles
  // On app start, check if tokens exist

  const [userLocation, setUserLocation] = useState<
    LocationCoordinates | undefined
  >(undefined);


  const checkAuth = async () => {
    const token = await Storage.getItem(ID_TOKEN);

    if (!token) return false;

    const { email } = decodeJwtToken(token);
    if (!email) throw new Error("Email is undefined in the token");

    await login(email);
    return true;
  };

  useEffect(() => {
    const logoutHandler = () => void logout({ sessionEnded: true });
    authEmitter.on("logout", logoutHandler);
    return () => {
      authEmitter.off("logout", logoutHandler);
    };
  }, []);

  const login = async (email: string) => {
    setUserProfile({ email });

    // The profile fetch is awaited before isAuthenticated is committed.
    // Setting the flag first meant a rejection here left the user "logged in"
    // while app/index.tsx recovered the rejection and routed to start-auth —
    // the Stacks() guard never corrects that direction, and login.tsx
    // suppresses its remembered-email prefill whenever isAuthenticated is
    // true, so the sign-in screen read as a first launch.
    let profile: Partial<UserModel> | null;
    try {
      profile = await userService.getProfile();
    } catch (error: any) {
      // Unreachable server, valid session: open the app on the cached data
      // instead of bouncing to sign-in. A user with tokens has a profile (it
      // is created before they can leave the profile step).
      // A 5xx is the same situation as no network: the server is down, the
      // session is fine. Treating it as fatal bounced signed-in users to the
      // sign-in screen whenever the API or its database had a bad moment.
      const status: number | undefined = error?.response?.status;
      // A cancelled request has no response either, but the API client cancels
      // only when there is no session left: that opened today for a moment.
      const serverDown =
        !isCancel(error) && (!error?.response || (status !== undefined && status >= 500));
      if (!error?.isAxiosError || !serverDown) throw error;
      profile = (await getUserInStorage().catch(() => null)) ?? { email };
    }

    if (profile) setUserProfile(profile);
    if (profile?.id) identifyUser(profile.id);

    // Committed before navigating, not after: the Stacks() guard redirects
    // away from any non-auth route while this is false.
    setIsAuthenticated(true);

    // Re-sync this device's push token silently — never prompt at login; a new
    // user gets asked after their first completion (see useCompleteTask).
    void syncPushToken({ prompt: false });

    // expo-router: navigate to tab screens by path via `router` (react-nav's
    // navigate('(tabs)', {screen}) doesn't resolve the group). `replace` drops
    // the auth stack so Back can't return to login.
    router.replace(
      profile
        ? (`/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.HOME_SCREEN}` as never)
        : (`/${ROUTE_NAMES.PROFILE.self}/${ROUTE_NAMES.PROFILE.REGISTER_PROFILE}` as never)
    );
  };

  /**
   * Sign out.
   *
   * Every step here is best-effort and independent. Previously all three
   * awaits were unguarded, so one rejection — a keychain error, an offline
   * device — skipped the cache clear, the state change, the toast and all
   * navigation, leaving the user signed in with tokens partially cleared and
   * no indication anything had happened. The context typed this `() => void`
   * while it was async, so no caller could have noticed.
   *
   * A failure to clear tokens is reported rather than swallowed: leaving
   * credentials on the device is exactly what sign-out is for.
   */
  const logout = async (options: LogoutOptions = {}): Promise<void> => {
    // unregisterPushToken below makes a request; if its refresh fails that
    // emits "logout" again, which re-entered here and cleared twice.
    if (loggingOut.current) return;
    loggingOut.current = true;
    try {
      await doLogout(options);
    } finally {
      loggingOut.current = false;
    }
  };

  const doLogout = async ({ accountDeleted, sessionEnded }: LogoutOptions): Promise<void> => {
    // Deactivate the token server-side while we still hold a valid access
    // token. Never blocking: the server-side row going stale is recoverable,
    // a user stuck signed in is not. A deleted account's tokens rows are
    // already gone with it, and its refresh token is revoked — the call could
    // only fail. So it could for a session the server has ended, and today
    // stayed on screen while it was tried.
    if (accountDeleted || sessionEnded) {
      forgetPushToken();
    } else {
      // One after the other: ending the session kills the refresh token the
      // first may need.
      const deadline = Date.now() + SIGN_OUT_LIMIT_MS;
      try {
        await unregisterPushToken(deadline);
      } catch (error) {
        console.warn("Could not unregister push token:", error);
      }
      try {
        await authService.logoutUser(deadline);
      } catch {
        // Offline or refused: the phone is still signed out below.
      }
    }

    let tokensCleared = true;
    try {
      await clearTokens();
    } catch (error) {
      tokensCleared = false;
      console.error("Could not clear stored tokens:", error);
    }

    // Drop everything user-scoped so the next account on this device can't
    // rehydrate the previous user's data: the persisted query cache
    // (WG_QUERY_CACHE) and onboarding.
    //
    // queryClient.clear() alone only empties memory and relies on the
    // persister's throttled write to catch up — if the app is killed first,
    // the previous user's cache is still on disk at next launch. removeClient()
    // deletes the stored copy outright.
    queryClient.clear();
    try {
      await asyncStoragePersister.removeClient();
    } catch (error) {
      console.warn('Could not remove the persisted query cache:', error);
    }
    try {
      await onboardingService.reset();
    } catch (error) {
      console.warn("Could not reset onboarding state:", error);
    }
    // The outbox holds this user's queued reflections and onboarding choice;
    // left in place it replayed them under the next account to sign in. The
    // cached location is precise lat/long. The next user is never asked about
    // a goal this one signed.
    await Promise.all([
      clearOutbox().catch((e) => console.warn("Could not clear outbox:", e)),
      removeCachedData(USER_LOCATION).catch(() => undefined),
      removeCachedData(UNANSWERED_GOAL).catch(() => undefined),
    ]);

    resetTimezoneSync();
    resetAnalyticsUser();
    // The guard's redirect replaces only the top screen: from one pushed over
    // the tabs, this user's tabs stayed mounted under the next user's.
    // ponytail: pops one stack level. A session that expires on a second screen
    // inside a pushed stack (the chat's image viewer) still leaves the tabs.
    if (router.canDismiss()) router.dismissAll();
    setUserProfile(null);
    setIsAuthenticated(false);

    if (tokensCleared) {
      if (accountDeleted) showInfoMessage("Your account has been deleted.");
      else if (sessionEnded) showInfoMessage("Your session ended. Sign in again.");
      else showInfoMessage("Signed out.");
    } else {
      showErrorMessage(
        "Signed out, but your saved credentials could not be removed from this device.",
      );
    }

    // Navigation is the Stacks() guard's job — flipping isAuthenticated
    // renders its <Redirect>. The two imperative calls that used to follow
    // raced it, and navigation.replace('login') named a route that is not
    // root-level.
  };

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        login,
        logout,
        setAuthenticated: setIsAuthenticated,
        userProfile,
        setUserProfile,
        checkAuth,
        userLocation,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
