
import ApiService from "./api.service";
import { formatErrorMessage, setUserInStorage } from "@/helpers";
import { CreateUserModel, UserModel } from "@/models";
import { HttpStatusCode } from "axios";
import { identifyUser } from "./observability";

class UserService {
    private userEndPoint: string;
    private userConfigEndPoint: string;

    constructor(private readonly apiService: ApiService) {
        this.userEndPoint = '/users';
        this.userConfigEndPoint = '/user-deed-configs';
    }

    async createProfile(profileData: CreateUserModel): Promise<UserModel> {
        try {
            const { data } = await this.apiService.post<UserModel>(this.userEndPoint, profileData);
            // login() identifies only when a profile already exists, so a new
            // user's whole first session (deck, match, wizard, goal_signed) was
            // anonymous until the next cold launch.
            identifyUser(data.id);
            await setUserInStorage(data);
            return data;
        } catch (error: any) {
            // The profile is already there (a first attempt that timed out here
            // but finished on the server): use it, or the form is a dead end.
            // A 409 for someone else's profile finds none and still throws.
            if (error?.response?.status === HttpStatusCode.Conflict) {
                const existing = await this.getProfile().catch(() => null);
                if (existing) {
                    identifyUser(existing.id);
                    return existing;
                }
            }
            throw new Error(formatErrorMessage(error));
        }
    }

    // async createConfig(userId: number): Promise<any> {
    //     try {
    //         const { data } = await this.apiService.post<any>(`${this.userConfigEndPoint}/user/${userId}`);
    //         return data;
    //     } catch (error: any) {
    //         throw new Error(formatErrorMessage(error));
    //     }
    // }

    async getProfile(): Promise<UserModel | null> {
        try {
            const { data } = await this.apiService.get<UserModel>(`${this.userEndPoint}/profile`);
            await setUserInStorage(data);
            return data;
        }
        catch (error: any) {
            // No response at all (offline, timeout) or a 5xx (server down):
            // rethrow as-is so callers can tell "can't reach a working server"
            // from "the server said no". Wrapping a 5xx in a plain Error made
            // login() drop signed-in users on the sign-in screen during outages.
            if (!error?.response || error.response.status >= 500) throw error;
            const statusCode = error.response?.data?.statusCode;

            if (statusCode === HttpStatusCode.NotFound && error.response?.data?.message?.includes('not found')) {
                return null;
            }

            throw new Error(formatErrorMessage(error));
        }
    }

    async updateProfile(profileData: UserModel): Promise<UserModel> {
        try {
            // Send only UpdateUserDto fields — the backend ValidationPipe
            // (forbidNonWhitelisted) rejects extras like id/role/age.
            const allowed = [
                'email', 'firstName', 'lastName', 'dateOfBirth',
                'gender', 'latitude', 'longitude',
            ] as const;
            const payload: Record<string, unknown> = {};
            for (const key of allowed) {
                const value = (profileData as unknown as Record<string, unknown>)[key];
                if (value !== undefined) payload[key] = value;
            }
            const { data } = await this.apiService.put<UserModel>(`${this.userEndPoint}/profile`, payload);
            await setUserInStorage(data);
            return data;
        } catch (error: any) {
            throw new Error(formatErrorMessage(error));
        }
    }

    /**
     * Permanently delete the account and everything it owns (DELETE /users/me:
     * DB rows cascade, the Cognito identity and uploaded photos are removed).
     * A 404 means the account is already gone — e.g. a first attempt that
     * finished server-side after the client timed out — so it counts as done.
     */
    async deleteAccount(): Promise<void> {
        try {
            await this.apiService.delete(`${this.userEndPoint}/me`);
        } catch (error: any) {
            if (error?.response?.status === HttpStatusCode.NotFound) return;
            throw new Error(formatErrorMessage(error));
        }
    }

    /** Persist the onboarding choices (tone + matched mentor) server-side so
     *  "your mentor" and the voiced-surface tone survive a reinstall and are
     *  the single source of truth — not local AsyncStorage (S47 tone, S51a
     *  personalityId). Both fields ride the one profile PUT.
     *
     *  Rejects with the raw axios error, unwrapped: the outbox keeps an entry
     *  only when isRetryable() can see it is an axios error with no response
     *  or a 5xx. Wrapping it in a plain Error made every failure, offline
     *  included, look permanent, so the first drain dropped the user's choice.
     *  No caller shows the message. */
    async updateOnboarding(choice: { tone?: string; personalityId?: string }): Promise<void> {
        await this.apiService.put(`${this.userEndPoint}/profile`, choice);
    }

    /** Move the evening push. Nothing is stored here: the answer can arrive
     *  after a sign-out, and only the caller knows whose profile is open. */
    async updateCheckInHour(checkInHour: number): Promise<UserModel> {
        const { data } = await this.apiService.put<UserModel>(`${this.userEndPoint}/profile`, { checkInHour });
        return data;
    }
}

const userService = new UserService(ApiService);

export default userService;
