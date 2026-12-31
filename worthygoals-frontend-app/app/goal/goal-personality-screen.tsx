/**
 * Goal creation ③ · SIGN THE CONTRACT (Hi-Fi flow ② · screen 06, step 3/3).
 * "Who's going to hold you to this?" Picking a personality should feel like
 * signing — the selected mentor confirms in their own voice before the one tap
 * that is the verbal contract. Uses the WG roster (Marcus / Lyra / Goggs) so it
 * renders on-brand even before the backend mentor table is reseeded; the real
 * backend mentorId is merged in by slug when available (U2 handoff). U5 reskin.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { CommonActions, usePreventRemove } from '@react-navigation/native';
import { uuid } from 'expo-modules-core';
import type { ApiCreateGoalPayload } from '@/types/api';

import { Button, Card, Header, MentorAvatar, Screen, StepDots, Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import { PERSONALITIES, PersonalitySlug, personaBySlug } from '@/constants/Personalities';
import { useMentors } from '@/hooks/useMentors';
import { useProfile } from '@/hooks/useProfile';
import { useCreateGoal } from '@/hooks/useCreateGoal';
import { goalsApiService } from '@/services/goals.service';
import Storage from '@/helpers/StorageUtilAsync';
import { isHelpShownSince } from '@/helpers/taskOutbox';
import { ROUTE_NAMES } from '@/constants/Routes';
import { UNANSWERED_GOAL } from '@/constants/Storage';
import { optCategory } from '@/constants/Goals';

type GoalDraft = Omit<ApiCreateGoalPayload, 'id' | 'mentorId'>;

const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/**
 * The draft the propose screen serialises into the route. Parsed field by
 * field: JSON.parse returns `any`, and spreading `any` into the payload erased
 * every constraint the generated type carries — the only write call site in
 * the app was untyped. Returns null when there is no usable title.
 */
function parseGoalDraft(raw?: string): GoalDraft | null {
  let v: unknown;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const title = optStr(o.title)?.trim();
  if (!title) return null;
  return {
    title,
    description: optStr(o.description),
    costText: optStr(o.costText),
    benefitText: optStr(o.benefitText),
    failureText: optStr(o.failureText),
    deadline: optStr(o.deadline),
    category: optCategory(o.category),
    stakeAmount:
      typeof o.stakeAmount === 'number' && o.stakeAmount > 0 ? o.stakeAmount : undefined,
    repeatRule:
      o.repeatRule && typeof o.repeatRule === 'object' && !Array.isArray(o.repeatRule)
        ? (o.repeatRule as GoalDraft['repeatRule'])
        : undefined,
  };
}

export default function GoalPersonalityScreen() {
  const { space, colors } = useAppTheme();
  const { goalData, goalId, mentor, onboarding } = useLocalSearchParams<{ goalData: string; goalId?: string; mentor?: string; onboarding?: string }>();
  // Step 1's id, so that a goal signed twice is one goal. A deep link can put
  // anything here, and the server refuses what is not an id.
  const [ownId] = useState(() => uuid.v4());
  const id = goalId && UUID_V4.test(goalId) ? goalId : ownId;

  // A deep link can put anything in goalData (the scheme is public). JSON.parse
  // used to run unguarded inside render, so a malformed value threw into the
  // error boundary instead of just landing on an empty draft.
  const parsedGoal = useMemo(() => parseGoalDraft(goalData), [goalData]);

  // Pre-selection, in order: the mentor this goal was started from ("Set a goal
  // with X"), then the user's own mentor from the profile, then Marcus. The
  // onboarding value in local storage was used before, but it is empty after
  // a sign-in on a fresh install, so every user fell through to Marcus.
  const { mentorSlug: profileSlug } = useProfile();
  const [picked, setPicked] = useState<PersonalitySlug | null>(
    personaBySlug(mentor)?.slug ?? null,
  );
  const selected: PersonalitySlug = picked ?? profileSlug ?? 'marcus';
  const { createGoal, saving } = useCreateGoal({ onboarding: onboarding === 'true' });
  const { resolveMentorId } = useMentors();

  const selectedPersona = personaBySlug(selected)!;
  // The contract is confirmed in the chosen mentor's own colour (§F).
  const { voice } = useAppTheme(selected);

  // Sending mentorId: undefined is accepted by the DTO and then silently
  // resolves to Marcus in the weekly review — for the life of the goal. A goal
  // signed to the wrong mentor is worse than a goal not saved, so an
  // unresolved mentor stops the flow rather than guessing.
  // The button was disabled by the mutation's pending flag, which is still
  // false while resolveMentorId() fetches — a second tap there made a second
  // identical goal. A ref closes that window synchronously.
  const signing = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const handleSign = async () => {
    if (signing.current) return;
    signing.current = true;
    setSubmitting(true);
    try {
      await signGoal();
    } finally {
      signing.current = false;
      setSubmitting(false);
    }
  };

  // Left while it is being signed, the goal could be signed again from step 2.
  // This is for a swipe and Android's back; signing itself leaves by another action.
  const busy = saving || submitting;
  const navigation = useNavigation();
  usePreventRemove(busy, ({ data: { action } }) => {
    if (action.type === 'GO_BACK' || action.type === 'POP') return;
    navigation.dispatch({ source: undefined, ...action }); // as step 2 does
  });
  // Blocked, the swipe still slid the page away and back. The stack around the
  // wizard takes a swipe this one refuses, so both are told.
  useEffect(() => {
    for (const nav of [navigation, navigation.getParent()]) {
      nav?.setOptions({ gestureEnabled: !busy });
    }
  }, [navigation, busy]);

  // A try that timed out may have been saved all the same. Signed again from a
  // new wizard, which has a new id, it was a second goal. Once answered, the
  // question is not asked again on this screen. Signing does not wait for the
  // answer, which signs again: Android drops an alert raised while the app is
  // away, or replaces it by another one, and the button would stay busy for good.
  // ponytail: a first try that reaches the server only after this look is not seen.
  const agreedId = useRef<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  /** Null when it is asked, the wizard is gone, or help is on screen. */
  const idToSign = async (started: number): Promise<string | null> => {
    if (agreedId.current) return agreedId.current;
    const earlierId = await Storage.getItem(UNANSWERED_GOAL).catch(() => null);
    if (!earlierId || earlierId === id) return id;
    const goals = await goalsApiService.list();
    // Signed out meanwhile: the next user would be asked about this one's goal.
    if (gone.current || isHelpShownSince(started)) return null;
    // Paused or let go, they have seen it.
    const earlier = goals.find((g) => g.id === earlierId && g.status === 'active');
    if (!earlier) return id;
    const signAs = (agreed: string) => () => {
      agreedId.current = agreed;
      void handleSign();
    };
    Alert.alert(
      'Is this the same goal?',
      `“${earlier.title}” was saved after all. Replace it, or keep both? If you answered or changed a task there, its tasks stay.`,
      [
        { text: 'Not yet', style: 'cancel' },
        { text: 'Keep both', onPress: signAs(id) },
        { text: 'Replace it', onPress: signAs(earlierId) },
      ],
    );
    return null;
  };

  const signGoal = async () => {
    if (!parsedGoal) {
      Alert.alert('Nothing to sign', 'This goal draft is missing its title. Go back and try again.');
      return;
    }
    const mentorId = await resolveMentorId(selected).catch(() => null);
    if (mentorId == null) {
      Alert.alert(
        'Could not reach your mentor',
        `We couldn't confirm ${selectedPersona.name} with the server, and we won't sign this goal to the wrong mentor. Check your connection and try again.`,
      );
      return;
    }

    const started = Date.now();
    try {
      const signedId = await idToSign(started);
      if (!signedId) return;
      await createGoal({ ...parsedGoal, id: signedId, mentorId });
      // A notification tapped meanwhile opened its page over the wizard, and the
      // moves below change only the page on top. Take the wizard out from under
      // it: left there, its next goal would replace this one.
      if (!navigation.isFocused()) {
        const wizard = navigation.getState()?.key;
        navigation.getParent()?.dispatch((root) => {
          const routes = root.routes.filter((r) => r.state?.key !== wizard);
          return {
            ...CommonActions.reset({ ...root, routes, index: routes.length - 1 }),
            target: root.key,
          };
        });
        return;
      }
      // The onboarding wizard sits on top of today: pop back to it rather than
      // stacking a second copy of the tabs.
      if (onboarding === 'true') {
        router.dismissTo(`/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.HOME_SCREEN}` as never);
      } else {
        router.replace(
          `/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.GOAL_LIST_SCREEN}` as never,
        );
      }
    } catch {
      // Not over the help that an answer sent meanwhile called up.
      if (isHelpShownSince(started)) return;
      Alert.alert('Could not save', 'Something went wrong saving your goal. Please try again.');
    }
  };

  return (
    <Screen scroll>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: space['5'],
        }}
      >
        <StepDots total={3} active={2} />
        <Text variant="mono">3 / 3</Text>
      </View>
      <Header
        title="Who's going to hold you to this?"
        onBack={() => router.back()}
        backDisabled={busy}
      />

      <View style={{ gap: space['4'] }}>
        {PERSONALITIES.map((p) => (
          <Card
            key={p.slug}
            selected={p.slug === selected}
            onPress={() => setPicked(p.slug)}
            accessibilityLabel={`${p.name}, ${p.role}`}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space['4'] }}>
              <MentorAvatar mentor={p.slug} size={48} />
              <View style={{ flex: 1 }}>
                <Text variant="title">{p.name}</Text>
                <Text variant="muted">{p.role}</Text>
              </View>
            </View>
          </Card>
        ))}
      </View>

      <Card style={{ marginTop: space['6'], backgroundColor: colors.canvas }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space['2'],
            marginBottom: space['3'],
          }}
        >
          <MentorAvatar mentor={selected} size={26} decorative />
          <Text variant="eyebrow">{selectedPersona.name}</Text>
        </View>
        {/* As far as reading copy: at a headline's limit it ended up smaller than "the steady one". */}
        <Text
          variant="display"
          maxFontSizeMultiplier={1.6}
          style={[{ fontSize: 18, lineHeight: 24 }, voice]}
        >
          {`“${selectedPersona.sampleLine}”`}
        </Text>
      </Card>

      <View style={{ marginTop: space['8'], paddingBottom: space['4'], gap: space['1'] }}>
        <Button label="Sign me up" onPress={handleSign} loading={busy} disabled={busy} />
        <Text variant="muted" style={{ textAlign: 'center' }}>
          One tap = a verbal contract.
        </Text>
      </View>
    </Screen>
  );
}
