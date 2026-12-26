/**
 * Journey ④ · Confirm — the matched personality confirms in their own voice,
 * then we drop the user into the app. Persists the tone + matched mentor so the
 * new user "lands with a matched mentor + a saved tone preference" and the
 * choice survives a reload (U4 exit criteria).
 */
import React, { useEffect } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

import { Button, MentorAvatar, Screen, Text } from '@/components/ui';
import { ROUTE_NAMES } from '@/constants/Routes';
import { personaBySlug, PersonalitySlug } from '@/constants/Personalities';
import onboardingService from '@/services/onboarding.service';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useGoals } from '@/hooks/useGoals';

// In-voice confirmation lines (Hi-Fi: picking a personality feels like signing).
// No day or clock time: the first task can be due today, or there may be none yet.
const CONFIRM_LINE: Record<PersonalitySlug, string> = {
  marcus: "I've got it. You say it, I hold you to it. Don't make me come looking.",
  lyra: "I've got you. We start when you're ready — gently, but we start.",
  goggs: "LOCKED IN. NO SNOOZE. LET'S MOVE.",
};

export default function ConfirmScreen() {
  const queryClient = useQueryClient();
  // Only the slug is taken from the route, and only as a lookup key into the
  // local roster — name and id are never trusted from a (public) deep link.
  const { slug } = useLocalSearchParams<{ slug?: string }>();

  const persona = personaBySlug(slug);
  const { space, voice } = useAppTheme(persona?.slug);

  useEffect(() => {
    if (!persona) return;
    onboardingService
      .save({
        tone: persona.tone,
        mentorSlug: persona.slug,
      })
      .then(() => {
        // The save persisted tone + personalityId to the backend; refetch the
        // single profile source so `today`/`me` show the matched mentor now,
        // not on the next natural refetch (F1 tail).
        queryClient.invalidateQueries({ queryKey: ['profile'] });
      })
      .catch(() => {
        /* persistence is best-effort; the user can still proceed. */
      });
  }, [persona, queryClient]);

  // PRD §7.1: the first session ends with one goal. Only a user known to have
  // goals skips the wizard; one re-running onboarding with goals lands on
  // today as before. A failed fetch with nothing cached counts as "maybe no
  // goals": the wizard opens over today with "Later" beside it, rather than a
  // brand-new user landing on an empty today with neither. (A failed refetch
  // over cached goals still has them, so it skips the wizard.) "Let's go" is
  // held while the first fetch is in flight: tapping it then used to read the
  // empty placeholder as "has goals unknown" and skip the wizard on slow
  // networks.
  const { goals, loading } = useGoals();
  const needsFirstGoal = !loading && goals.length === 0;

  // dismissTo, not dismissAll() + replace(): dismissAll pops only the journey's
  // own nested stack. This drops the whole journey, back to the tabs when it was
  // opened from the me tab, or puts the tabs in its place for a new user (the
  // profile form has already replaced itself with the journey).
  const enter = (withGoal: boolean) => {
    router.dismissTo(
      `/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.HOME_SCREEN}` as never,
    );
    // Pushed on top of today, so Back (or Android's hardware back) from the
    // wizard lands on today instead of leaving the app. `mentor` is the same
    // pre-select "Set a goal with X" uses.
    if (withGoal) {
      router.push({
        pathname: `/${ROUTE_NAMES.GOAL.self}/${ROUTE_NAMES.GOAL.GOAL_CREATE_SCREEN}`,
        params: { ...(persona ? { mentor: persona.slug } : {}), onboarding: 'true' },
      } as never);
    }
  };

  const displayName = persona?.name ?? 'Your mentor';
  const line = persona ? CONFIRM_LINE[persona.slug] : "Let's get to work.";

  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <MentorAvatar mentor={slug} size={88} decorative />
        <Text variant="eyebrow" color="primary" style={{ marginTop: space['6'] }}>
          {displayName}
        </Text>
        <Text
          variant="display"
          style={[
            { fontSize: 26, lineHeight: 34, textAlign: 'center', marginTop: space['4'] },
            persona && voice,
          ]}
        >
          {`"${line}"`}
        </Text>
      </View>

      <View style={{ paddingBottom: space['4'], gap: space['1'] }}>
        <Button label="Let's go" onPress={() => enter(needsFirstGoal)} loading={loading} />
        {needsFirstGoal ? (
          <Button label="Later" variant="link" onPress={() => enter(false)} />
        ) : null}
      </View>
    </Screen>
  );
}
