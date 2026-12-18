/* ============================================================
   Mentor match — the app's onboarding tone test, ported.

   Copied from worthygoals-frontend-app/constants/Personalities.ts
   (TONE_TEST_CARDS, PERSONALITIES, toneFromScore, recommendPersonality)
   so the site and the app give the same answer for the same choices.
   Copied, not imported: the workspaces don't share code. If the app's
   deck or thresholds change, change them here too — mentor-match.spec.ts
   pins the app's own test cases.
   ============================================================ */

import { MENTOR_COLOR } from './content';

export type ToneKey = 'soft' | 'firm' | 'intense';
export type PersonalitySlug = 'lyra' | 'marcus' | 'goggs';

export interface Personality {
  slug: PersonalitySlug;
  name: string;
  role: string;
  sampleLine: string;
  tone: ToneKey;
  /** Site colour + the app avatar's shape (Lyra circle, Marcus rounded, Goggs square). */
  color: string;
  shape: 'circle' | 'rounded' | 'square';
}

/** Ordered soft → firm → intense, matching the tone spectrum. */
export const PERSONALITIES: Personality[] = [
  {
    slug: 'lyra', name: 'Lyra', role: 'the steady one', tone: 'soft',
    sampleLine: "You're allowed to be tired. Just don't be done.",
    color: MENTOR_COLOR.lyra, shape: 'circle',
  },
  {
    slug: 'marcus', name: 'Marcus', role: 'the lieutenant', tone: 'firm',
    sampleLine: "Same time tomorrow. Don't make me come looking.",
    color: MENTOR_COLOR.marcus, shape: 'rounded',
  },
  {
    slug: 'goggs', name: 'Goggs', role: 'the volume', tone: 'intense',
    sampleLine: "NO EXCUSES. WHO'S GOT NEXT?",
    color: MENTOR_COLOR.drill, shape: 'square',
  },
];

export const SLUG_FOR_TONE: Record<ToneKey, PersonalitySlug> = {
  soft: 'lyra',
  firm: 'marcus',
  intense: 'goggs',
};

/** The forced-choice deck: a soft framing or a hard one for each slip. */
export const TONE_TEST_CARDS: { soft: string; hard: string }[] = [
  { soft: "I'm disappointed in you.", hard: 'GET BACK UP. NOW.' },
  { soft: 'Rest. We go again tomorrow.', hard: 'NO DAYS OFF. MOVE.' },
  { soft: "It's okay to be tired.", hard: "TIRED ISN'T THE EXCUSE." },
  { soft: "Let's make it smaller.", hard: 'DO IT ANYWAY.' },
  { soft: 'I still believe in you.', hard: 'PROVE ME RIGHT.' },
  { soft: 'What got in the way?', hard: "WHAT'S THE EXCUSE?" },
];

/** Hard-pick ratio cut-offs, same as the app. */
const SOFT_BELOW = 0.34;
const FIRM_BELOW = 0.67;

/**
 * skipped (no answers) → firm (Marcus); mostly soft → soft (Lyra);
 * balanced → firm (Marcus); mostly hard → intense (Goggs).
 */
export function toneFromScore(hardCount: number, answered: number): ToneKey {
  if (answered <= 0) return 'firm';
  const ratio = hardCount / answered;
  if (ratio < SOFT_BELOW) return 'soft';
  if (ratio < FIRM_BELOW) return 'firm';
  return 'intense';
}

export function recommendPersonality(hardCount: number, answered: number): Personality {
  const slug = SLUG_FOR_TONE[toneFromScore(hardCount, answered)];
  return PERSONALITIES.find((p) => p.slug === slug)!;
}
