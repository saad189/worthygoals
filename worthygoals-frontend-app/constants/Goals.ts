import type { ApiCreateGoalPayload } from '@/types/api';

type GoalCategory = ApiCreateGoalPayload['category'];

// The backend accepts these three (GoalCategory). Anything else — the AI
// draft can name categories the backend doesn't have (tracker D6) — is
// dropped so the server's default applies, rather than sent and 400'd.
export const CATEGORIES: ReadonlyArray<GoalCategory> = ['power', 'knowledge', 'spiritual'];
export const optCategory = (v: unknown): GoalCategory => CATEGORIES.find((c) => c === v);
