import type { ApiCreateGoalPayload } from '@/types/api';

type GoalCategory = ApiCreateGoalPayload['category'];

// The backend accepts these three (GoalCategory). Anything else — the AI
// draft can name categories the backend doesn't have (tracker D6) — is
// dropped so the server's default applies, rather than sent and 400'd.
export const CATEGORIES: ReadonlyArray<GoalCategory> = ['power', 'knowledge', 'spiritual'];
export const optCategory = (v: unknown): GoalCategory => CATEGORIES.find((c) => c === v);

/** The wizard's labels for what the user wrote, also used on the goal page and on edit. */
export const DEAL_LABELS = {
  costText: 'COST · WHAT IT TAKES',
  benefitText: 'BENEFIT · WHY IT MATTERS',
  failureText: "FAILURE · WHAT'S LOST",
} as const;
export type DealKey = keyof typeof DEAL_LABELS;
export const DEAL_KEYS = Object.keys(DEAL_LABELS) as DealKey[];

/** The server's cap on "Push harder" (MAX_PUSH_LEVEL). */
export const PUSH_MAX = 3;
