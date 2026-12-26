import axios, {
  InternalAxiosRequestConfig as OriginalInternalAxiosRequestConfig,
  AxiosRequestConfig,
  AxiosResponse,
  AxiosError,
  HttpStatusCode,
} from "axios";
import { ACCESS_TOKEN, ID_TOKEN, REFRESH_TOKEN } from "@/constants";
import Storage from "@/helpers/SecureStorageUtil";
import config from "@/constants/Config";
import { clearTokens, decodeJwtToken, isTimeNearExpiry } from "@/helpers";
import { AuthTokens } from "@/models";
import { authEmitter } from "@/core";

const BASE_URL = config.apiUrl;

// With no baseURL axios issues relative requests, which fail as generic network
// errors — the app then reports "Check your connection" on working Wi-Fi.
// EAS does not read .env*.local, so an EAS build with no `env` block in
// eas.json lands here, and the misconfiguration is indistinguishable from a
// real outage. Say which one it is.
if (!BASE_URL) {
  console.error(
    '[api] EXPO_PUBLIC_API_URL is not set — every request will fail and be' +
    ' reported as a connection problem. Local builds read .env.local (see' +
    ' .env.local.example); EAS builds read the `env` block in eas.json.',
  );
}

interface InternalAxiosRequestConfig
  extends OriginalInternalAxiosRequestConfig {
  _retry?: boolean;
}

/**
 * Default request timeout. Fine for ordinary CRUD.
 *
 * It is NOT fine for the AI-backed routes: the backend's own worst case for an
 * AI response is ~10s, so this aborted the client at exactly the budget the
 * server was allowed to use. Those routes pass AI_REQUEST_TIMEOUT_MS instead.
 */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Timeout for routes that wait on a model (goal proposal, weekly review).
 * Generous on purpose — a slow answer is worth more than a guaranteed failure.
 */
export const AI_REQUEST_TIMEOUT_MS = 60_000;

const apiClient = axios.create({
  baseURL: BASE_URL,
  timeout: DEFAULT_TIMEOUT_MS,
});

// Single-flight guard: while a refresh is in progress, concurrent callers
// await the same promise instead of each starting their own — otherwise
// refresh-token rotation invalidates the token the others are using and
// cascades into spurious logouts on a cold foreground (F4).
let refreshInFlight: Promise<string | null> | null = null;

export const refreshAccessToken = (): Promise<string | null> => {
  if (!refreshInFlight) {
    refreshInFlight = doRefreshAccessToken().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
};

/**
 *  Function to refresh the access token using the refresh token.
 * @returns {string|null}
 */
const doRefreshAccessToken = async (): Promise<string | null> => {
  const [refreshToken, accessToken] = await Promise.all([
    Storage.getItem(REFRESH_TOKEN),
    Storage.getItem(ACCESS_TOKEN),
  ]);

  if (!refreshToken || !accessToken) {
    return null;
  }
  // Signed out (or switched account) while the refresh was in flight: its
  // answer, good or bad, is no longer about the session on this device.
  const isCurrent = async () =>
    (await Storage.getItem(REFRESH_TOKEN)) === refreshToken;
  try {
    // It's important to use a separate instance or the base URL so that
    // this call is not intercepted by our interceptors.
    const { username } = decodeJwtToken(accessToken);
    const { data } = await axios.post<AuthTokens>(
      `${BASE_URL}/auth/refresh-token`,
      { username, refreshToken },
      // Without a timeout a hung refresh never settled, and every request
      // waiting on refreshInFlight hung with it.
      { timeout: DEFAULT_TIMEOUT_MS }
    );

    const {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      idToken,
    } = data;

    // Storing it would put the previous user's session back.
    if (!(await isCurrent())) return null;

    await Promise.all([
      Storage.setItem(ACCESS_TOKEN, newAccessToken),
      Storage.setItem(ID_TOKEN, idToken),
    ]);
    // Signed out while they were being written: the next launch would open on
    // them. The refresh token goes last, because writing it (the server sends
    // the same one back) would hide that sign-out had just removed it.
    if (!(await isCurrent())) {
      await clearTokens();
      return null;
    }
    if (newRefreshToken && newRefreshToken !== refreshToken) {
      await Storage.setItem(REFRESH_TOKEN, newRefreshToken);
    }

    return newAccessToken;
  } catch (error) {
    // Only the server saying the refresh token is bad ends the session. A
    // network failure, timeout or 5xx used to log the user out and wipe their
    // cache the first time they opened the app offline after an hour.
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    if (status === 400 || status === 401) {
      if (await isCurrent()) authEmitter.emit("logout");
      return null;
    }
    // Carry on with the old token: offline, the request fails as a network
    // error (which the outbox handles); online, a 401 retries the refresh.
    return accessToken;
  }
};

/**
 * A POST for the session that is being signed out, over by `deadline` (ms).
 * Call it while the access token is still stored.
 *
 * Bare axios, not apiClient: its interceptors would answer a 401 here with a
 * refresh and a retry that know no time limit, and a late one would do that
 * with the tokens of the next person to sign in.
 *
 * An expired access token is refused while its refresh token still works, so
 * it is refreshed once, through the shared refresh. That one drops an answer
 * that lands after the tokens were cleared.
 */
export const postBeforeSignOut = async (
  url: string,
  deadline: number,
  data?: unknown,
): Promise<void> => {
  const accessToken = await Storage.getItem(ACCESS_TOKEN);
  if (!accessToken) return;

  // Never 0: axios reads that as no limit.
  const timeLeft = () => Math.max(deadline - Date.now(), 1);
  const post = (token: string) =>
    axios.post(`${BASE_URL}${url}`, data, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: timeLeft(),
    });

  try {
    await post(accessToken);
  } catch (error) {
    if (!axios.isAxiosError(error) || error.response?.status !== HttpStatusCode.Unauthorized) throw error;
    const fresh = await Promise.race([
      refreshAccessToken(),
      new Promise<null>((resolve) => setTimeout(resolve, timeLeft(), null)),
    ]);
    // The old token comes back when the refresh could not reach the server.
    if (fresh && fresh !== accessToken) await post(fresh);
  }
};

// Request interceptor: adds Authorization header and refreshes the token if needed.
apiClient.interceptors.request.use(
  async (
    config: InternalAxiosRequestConfig
  ): Promise<InternalAxiosRequestConfig> => {
    let accessToken = await Storage.getItem(ACCESS_TOKEN);

    if (accessToken) {
      const { exp } = decodeJwtToken(accessToken);
      if (isTimeNearExpiry(exp)) {
        accessToken = await refreshAccessToken();
        if (!accessToken) {
          return Promise.reject(
            new axios.Cancel("Session expired, please log in again.")
          );
        }
      }

      config.headers.Authorization = `Bearer ${accessToken}`;
    } else if (!config.url?.startsWith("/auth/")) {
      // Signed out: the server could only answer 401, so that is the answer.
      // Sign-out empties the query cache while the last screen is still
      // mounted, and its next render asked for the profile, goals and mentors.
      return Promise.reject(
        new AxiosError("Signed out", AxiosError.ERR_BAD_REQUEST, config, null, {
          status: HttpStatusCode.Unauthorized,
          statusText: "",
          headers: {},
          config,
          data: undefined,
        })
      );
    }
    return config;
  },
  (error: any) => Promise.reject(error)
);

// Response interceptor: catches errors and attempts a refresh once.
apiClient.interceptors.response.use(
  (response: AxiosResponse): AxiosResponse => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig;
    // If the server responds with 401 and we haven't retried yet, attempt a token refresh.
    if (
      error.response?.status === HttpStatusCode.Unauthorized &&
      originalRequest &&
      !originalRequest._retry
    ) {
      originalRequest._retry = true;

      const newAccessToken = await refreshAccessToken();

      if (newAccessToken) {
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        return apiClient(originalRequest);
      }
    }

    if (error.response) {
      // Don't leak server error payloads (may carry PII) to prod device logs (F7).
      if (__DEV__) console.log("Error response data:", error.response.data);
    } else if (error.request) {
      if (__DEV__) console.log("Error request:", error.request);
      error.message = "Couldn't reach the server. Check your connection.";
    } else {
      if (__DEV__) console.log("Error message:", error.message);
      error.message = "Something went wrong";
    }
    return Promise.reject(error);
  }
);

interface ApiService {
  get: <T>(url: string, params?: any, config?: AxiosRequestConfig) => Promise<AxiosResponse<T>>;
  post: <T>(url: string, data?: any, config?: AxiosRequestConfig) => Promise<AxiosResponse<T>>;
  patch: <T>(url: string, data?: any, config?: AxiosRequestConfig) => Promise<AxiosResponse<T>>;
  put: <T>(url: string, data?: any, config?: AxiosRequestConfig) => Promise<AxiosResponse<T>>;
  delete: <T>(url: string, config?: AxiosRequestConfig) => Promise<AxiosResponse<T>>;
}

const ApiService: ApiService = {
  get: (url, params, config) => apiClient.get(url, { params, ...config }),
  post: (url, data, config) => apiClient.post(url, data, config),
  patch: (url, data, config) => apiClient.patch(url, data, config),
  put: (url, data, config) => apiClient.put(url, data, config),
  delete: (url, config) => apiClient.delete(url, config),
};

export default ApiService;
