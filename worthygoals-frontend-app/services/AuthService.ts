import { AuthTokens, ConfirmPasswordModel, ConfirmSignUpModel, LoginInfo, SignUpInfo } from "@/models";
import { ACCESS_TOKEN, ID_TOKEN, REFRESH_TOKEN } from "@/constants";
import { formatErrorMessage } from "@/helpers";
import ApiService, { refreshAccessToken } from "./api.service";
import Storage from "@/helpers/SecureStorageUtil";
import axios, { HttpStatusCode } from "axios";
import config from "@/constants/Config";

/** Sign-out waits this long for the server at most, a refresh included. */
const LOGOUT_TIMEOUT_MS = 3_000;

class AuthService {
    private endpoint: string;

    constructor(private readonly apiService: ApiService) {
        this.endpoint = '/auth';
    }

    async loginUser(authInfo: LoginInfo) {
        try {
            const { data } = await this.apiService.post<AuthTokens>(`${this.endpoint}/login`, authInfo);
            const { accessToken, idToken, refreshToken } = data;

            await Promise.all([Storage.setItem(ACCESS_TOKEN, accessToken),
            Storage.setItem(ID_TOKEN, idToken), Storage.setItem(REFRESH_TOKEN, refreshToken)]);

            return true;
        }
        catch (error: any) {
            const statusCode = error.response?.data?.statusCode;

            if (statusCode === HttpStatusCode.BadRequest && error.response?.data?.message?.includes('not confirmed')) {
                return false;
            }
            throw new Error(formatErrorMessage(error));
        }
    }

    /**
     * Ends the session on the server: without it the refresh token outlives the
     * sign-out by weeks. Call it while the access token is still stored.
     *
     * Bare axios, not apiService: its interceptors would answer a 401 here with
     * a refresh and a retry that know no time limit, and a late one would do
     * that with the tokens of the next person to sign in.
     *
     * An expired access token is refused while its refresh token still works, so
     * it is refreshed once, through the shared refresh. That one drops an answer
     * that lands after the tokens were cleared.
     *
     * ponytail: the backend uses Cognito's GlobalSignOut, so this signs out the
     * person's other devices too. If that matters, send the refresh token and
     * use RevokeToken, which ends this session only.
     */
    async logoutUser() {
        const accessToken = await Storage.getItem(ACCESS_TOKEN);
        if (!accessToken) return;

        const deadline = Date.now() + LOGOUT_TIMEOUT_MS;
        // Never 0: axios reads that as no limit.
        const timeLeft = () => Math.max(deadline - Date.now(), 1);
        const endSession = (token: string) =>
            axios.post(`${config.apiUrl}${this.endpoint}/logout`, undefined, {
                headers: { Authorization: `Bearer ${token}` },
                timeout: timeLeft(),
            });

        try {
            await endSession(accessToken);
        } catch (error) {
            if (!axios.isAxiosError(error) || error.response?.status !== HttpStatusCode.Unauthorized) throw error;
            const fresh = await Promise.race([
                refreshAccessToken(),
                new Promise<null>((resolve) => setTimeout(resolve, timeLeft(), null)),
            ]);
            // The old token comes back when the refresh could not reach the server.
            if (fresh && fresh !== accessToken) await endSession(fresh);
        }
    }

    async signupUser(signupInfo: SignUpInfo) {
        try {
            await this.apiService.post(`${this.endpoint}/signup`, signupInfo);
            return true;
        }
        catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }
    }


    async verifyEmail(verifyEmailData: ConfirmSignUpModel) {
        try {
            await this.apiService.post(`${this.endpoint}/confirm-signup`, verifyEmailData);
            return true;
        } catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }

    }

    async resendConfirmationCodeForVerification(email: string) {
        try {
            const response = await this.apiService.post(`${this.endpoint}/confirmation-code`, { email });
            return !!response.data;
        } catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }
    }

    async sendForgotPasswordCode(email: string) {
        try {
            const response = await this.apiService.post(`${this.endpoint}/forgot-password-code`, { email });
            return !!response.data;
        } catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }
    }

    async confirmNewPassword(confirmPasswordModel: ConfirmPasswordModel) {
        try {
            await this.apiService.post(`${this.endpoint}/change-password`, confirmPasswordModel);
            return true;
        } catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }
    }
}

const authService = new AuthService(ApiService);

export default authService;
