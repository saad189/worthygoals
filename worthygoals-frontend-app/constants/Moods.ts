/** The four moods a finished task can carry, with the ui/Icon that draws each. */
export const MOODS = [
  { score: 1, icon: 'frown-o', label: 'Tough' },
  { score: 2, icon: 'meh-o', label: 'Okay' },
  { score: 3, icon: 'smile-o', label: 'Good' },
  { score: 4, icon: 'fire', label: 'Great' },
] as const;

/** A board item without a score reads as "Good", as it always has. */
export const moodFor = (score?: number) => MOODS.find((m) => m.score === score) ?? MOODS[2];
