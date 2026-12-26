import { AuthTokens, ConfirmPasswordModel, ConfirmSignUpModel, LoginInfo, SignUpInfo } from "@/models";
import { ACCESS_TOKEN, ID_TOKEN, REFRESH_TOKEN } from "@/constants";
import { formatErrorMessage } from "@/helpers";
import ApiService from "./api.service";
import Storage from "@/helpers/SecureStorageUtil";
import axios, { HttpStatusCode } from "axios";
import config from "@/constants/Config";

/** Sign-out waits this long for the server at most. */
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
     * a refresh and a retry, and a late one would do that with the tokens of
     * the next person to sign in.
     *
     * ponytail: the backend uses Cognito's GlobalSignOut, so this signs out the
     * person's other devices too, and it does nothing once the access token has
     * expired. If either matters, send the refresh token and use RevokeToken,
     * which ends this session only.
     */
    async logoutUser() {
        const accessToken = await Storage.getItem(ACCESS_TOKEN);
        if (!accessToken) return;
        await axios.post(`${config.apiUrl}${this.endpoint}/logout`, undefined, {
            headers: { Authorization: `Bearer ${accessToken}` },
            timeout: LOGOUT_TIMEOUT_MS,
        });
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
