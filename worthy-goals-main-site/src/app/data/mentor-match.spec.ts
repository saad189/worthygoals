import { PERSONALITIES, TONE_TEST_CARDS, recommendPersonality } from './mentor-match';

// Pins the app's behaviour (worthygoals-frontend-app/constants/__tests__/
// Personalities-test.ts). If one of these fails, the site and the app now
// disagree about who someone's mentor is.
const DECK = TONE_TEST_CARDS.length;

/**
 * Expected mentor for 0…6 hard picks over the full 6-card deck. Note 4/6
 * (0.667) is still under the app's 0.67 cut-off, so it is Marcus, not Goggs.
 */
const EXPECTED_BY_HARD_COUNT = ['lyra', 'lyra', 'lyra', 'marcus', 'marcus', 'goggs', 'goggs'];

describe('mentor match (ported from the app)', () => {
  it('has the same three mentors and the same 6-card deck', () => {
    expect(PERSONALITIES.map((p) => p.slug)).toEqual(['lyra', 'marcus', 'goggs']);
    expect(DECK).toBe(EXPECTED_BY_HARD_COUNT.length - 1);
  });

  it('all-soft answers → Lyra, all-hard → Goggs, skipped → Marcus', () => {
    expect(recommendPersonality(0, DECK).slug).toBe('lyra');
    expect(recommendPersonality(DECK, DECK).slug).toBe('goggs');
    expect(recommendPersonality(0, 0).slug).toBe('marcus');
  });

  // Covers the app's own mixed cases: 1/6 → soft, 3/6 → firm, 5/6 → intense.
  it('maps every hard count over a full deck to the app’s mentor', () => {
    const actual = EXPECTED_BY_HARD_COUNT.map((_, hard) => recommendPersonality(hard, DECK).slug);
    expect(actual).toEqual(EXPECTED_BY_HARD_COUNT);
  });
});
