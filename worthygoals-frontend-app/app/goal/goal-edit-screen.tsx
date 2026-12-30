/**
 * Edit a goal or one of its tasks — reached from the goal view in the goals
 * tab ("edit" next to the goal title, "edit" on a task card).
 *
 * Until this existed a goal could not be renamed or removed, and a task could
 * not be made smaller after "Couldn't", which is what the explanation sheet
 * tells the user to do. One screen for both: the same two fields and the same
 * two actions. The backend PATCH/DELETE routes were already complete; deleting
 * a goal cascades to its tasks, completions and explanations.
 *
 * A goal also has what the wizard asked for: cost, reward, cost of quitting,
 * deadline, stake, mentor. With kind=task and no id the screen adds a task instead.
 */
import React, { useRef, useState } from 'react';
import { Alert, Keyboard, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { format } from 'date-fns';

import RepeatField, { Repeat, repeatRule, toRepeat } from '@/components/RepeatField';
import { Button, Card, Field, Header, MentorAvatar, Screen, Text } from '@/components/ui';
import { DEAL_KEYS, DEAL_LABELS, DealKey, PUSH_MAX } from '@/constants/Goals';
import { PERSONALITIES, PersonalitySlug, personaBySlug } from '@/constants/Personalities';
import { queryClient } from '@/core/queryClient';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useGoals } from '@/hooks/useGoals';
import { useMentors } from '@/hooks/useMentors';
import { useTasks } from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToastNotification';
import { goalsApiService } from '@/services/goals.service';
import { tasksService } from '@/services/tasks.service';
import {
  DeadlineField,
  StakeField,
  stakeOf,
  stakeProblem,
  TEXT_MAX,
  useAskBeforeBack,
} from './goal-propose-screen';

type Params = { kind?: string; id?: string; goalId?: string };

type TextKey = 'title' | 'description' | DealKey;

const refreshEverywhere = () => {
  // Not awaited: neither is the screen Save goes back to, and the review's
  // refetch waits on an AI reply per goal, which would hold up Save.
  for (const key of ['weekly-review', 'board']) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
  return Promise.all(
    ['goals', 'tasks', 'dashboard'].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key] }),
    ),
  );
};

/** An answer from the server only says "Request failed with status code 409". */
const reason = (e: any, fallback: string): string => (!e?.response && e?.message) || fallback;

export default function GoalEditScreen() {
  const { space } = useAppTheme();
  const navigation = useNavigation();
  const { showErrorMessage } = useToast();
  const { kind, id, goalId } = useLocalSearchParams<Params>();
  const isGoal = kind === 'goal';

  const adding = kind === 'task' && !id && !!goalId;

  const { goals } = useGoals();
  const { tasks } = useTasks(isGoal ? null : (goalId ?? null));
  const { mentors, resolveMentorId } = useMentors();
  const goal = isGoal ? goals.find((g) => g.id === id) : undefined;
  const oldTask = isGoal ? undefined : tasks.find((t) => t.id === id);
  const item = goal ?? oldTask;

  // Only what was changed, on top of the item: one that loads after the screen
  // opened isn't shown empty, and Save can't clear a field nobody touched.
  const [texts, setTexts] = useState<Partial<Record<TextKey, string>>>({});
  const [deadline, setDeadline] = useState<string>(); // '' once removed
  const [stakeOn, setStakeOn] = useState<boolean>();
  const [stake, setStake] = useState<string>();
  const [stakeRefused, setStakeRefused] = useState(0);
  const [mentor, setMentor] = useState<PersonalitySlug>();
  const [easedOff, setEasedOff] = useState(false);
  const [newRepeat, setRepeat] = useState<Repeat>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The tasks there were before the first try at adding one.
  const before = useRef<Set<string>>(null);

  const noun = isGoal ? 'goal' : 'task';

  const title = texts.title ?? item?.title ?? '';
  const description = texts.description ?? item?.description ?? '';
  const setText = (key: TextKey) => (v: string) => setTexts((t) => ({ ...t, [key]: v }));
  // The day itself: read as an instant it can land on the one before.
  const oldDay = goal?.deadline?.slice(0, 10) ?? '';
  const day = deadline ?? oldDay;
  const oldStake = goal?.stakeAmount && goal.stakeAmount > 0 ? goal.stakeAmount : null;
  const onLine = stakeOn ?? !!oldStake;
  // 1250.50, not 1250.5.
  const oldAmount = oldStake?.toFixed(oldStake % 1 ? 2 : 0) ?? '';
  const amount = stake ?? oldAmount;
  const newStake = stakeOf(onLine, amount);
  const badStake = stakeProblem(onLine, amount);
  const goalMentor = mentors.find((m) => m.id === goal?.mentorId)?.slug;
  const pushLevel = goal?.pushLevel ?? 0;
  const oldRepeat = toRepeat(
    { frequency: oldTask?.repeatFrequency, days: oldTask?.repeatDays },
    oldTask?.dueOn,
  );
  const repeat = newRepeat ?? oldRepeat;
  // Each occurrence of a repeating task is its own row.
  const repeats = !!oldTask && oldTask.repeatFrequency !== 'none';
  const today = format(new Date(), 'yyyy-MM-dd');
  const isOver = (t: typeof oldTask) => !!t?.dueOn && t.dueOn < today;
  // Not on an answered or missed day: that one is over, and the next one has its
  // own page.
  const canRepeat = adding || (oldTask?.status === 'pending' && !(repeats && isOver(oldTask)));
  const newRule = repeatRule(repeat);
  const repeatEdited =
    canRepeat && JSON.stringify(newRule) !== JSON.stringify(repeatRule(oldRepeat));

  const gone = !adding && (!id || !item);
  const edited =
    title !== (item?.title ?? '') ||
    description !== (item?.description ?? '') ||
    DEAL_KEYS.some((key) => (texts[key] ?? goal?.[key] ?? '') !== (goal?.[key] ?? '')) ||
    day !== oldDay ||
    onLine !== !!oldStake ||
    (onLine && amount !== oldAmount) ||
    (!!mentor && mentor !== goalMentor) ||
    easedOff ||
    repeatEdited;
  // Not once it is being saved or deleted: that leaves by itself.
  useAskBeforeBack(edited && !busy && !gone);

  if (gone) {
    return (
      <Screen>
        <Header eyebrow={`edit ${noun}`} title="Not found." onBack={() => router.back()} />
        <Text variant="muted">This {noun} isn't here any more.</Text>
      </Screen>
    );
  }

  const saveGoal = async (goalId: string, changed: Partial<Record<TextKey, string>>) => {
    let mentorId: number | undefined;
    if (mentor && mentor !== goalMentor) {
      const found = await resolveMentorId(mentor).catch(() => null);
      // As at signing: never save the goal to a mentor we couldn't confirm.
      if (found == null) {
        throw new Error(
          `We couldn't confirm ${personaBySlug(mentor)?.name} with the server. Check your connection and try again.`,
        );
      }
      mentorId = found;
    }
    await goalsApiService.update(goalId, {
      ...changed,
      ...(deadline !== undefined && { deadline: deadline || null }),
      ...(newStake !== oldStake && { stakeAmount: newStake }),
      ...(mentorId !== undefined && { mentorId }),
      ...(easedOff && { pushLevel: 0 }),
    });
  };

  // After a swipe back in the meantime, back would close the page they are on now.
  const done = () => (navigation.isFocused() ? router.back() : setBusy(false));
  // And the line on this page is not seen there. No goal's name in the toast: it
  // can come up on the sign-in page.
  const failed = (action: string, e: any) => {
    setError(reason(e, `Couldn't ${action}. Try again.`));
    if (!navigation.isFocused()) showErrorMessage(`Couldn't ${action} your ${noun}. Try again.`);
  };

  const save = async () => {
    setError('');
    if (badStake) {
      // The reason comes above Save and would push it down behind the keypad.
      Keyboard.dismiss();
      setStakeRefused((n) => n + 1);
      return;
    }
    setBusy(true);
    const changed: typeof texts = Object.fromEntries(
      Object.entries(texts).map(([key, v]) => [key, v.trim()]),
    );
    try {
      if (isGoal) await saveGoal(id!, changed);
      else if (id)
        await tasksService.update(id, {
          ...changed,
          ...(repeatEdited && { repeatFrequency: newRule.frequency, repeatDays: newRule.days }),
        });
      else {
        const { frequency, days } = newRule;
        const task = {
          goalId: goalId!,
          title: title.trim(),
          description: description.trim() || undefined,
          repeatFrequency: frequency,
          repeatDays: days,
        };
        // A try that timed out may have been saved: look before adding it twice.
        const known = before.current;
        const saved =
          !!known &&
          (await tasksService.list(task.goalId)).some(
            (t) =>
              !known.has(t.id) &&
              t.title === task.title &&
              (t.description || undefined) === task.description &&
              t.repeatFrequency === task.repeatFrequency &&
              String(t.repeatDays ?? '') === String(days ?? ''),
          );
        before.current ??= new Set(tasks.map((t) => t.id));
        if (!saved) await tasksService.create(task);
      }
      await refreshEverywhere();
      done();
    } catch (e: any) {
      // Answered meanwhile, on another phone: trying again won't help.
      const answered = !adding && repeatEdited && e?.response?.status === 409;
      failed(
        'save',
        answered
          ? new Error(
              'You’ve already answered this one, so how often it repeats can’t change here.',
            )
          : e,
      );
      // It may be there all the same: show it to someone who goes back instead.
      if (!isGoal) {
        for (const key of ['tasks', 'dashboard']) {
          void queryClient.invalidateQueries({ queryKey: [key] });
        }
      }
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      if (isGoal) await goalsApiService.remove(id);
      else await tasksService.remove(id);
      await refreshEverywhere();
      done();
    } catch (e: any) {
      failed('delete', e);
      setBusy(false);
    }
  };

  // A habit set to once ends when that one is deleted, and its missed days go too.
  const parent = tasks.find((t) => t.id === oldTask?.parentTaskId);
  const endsHabit =
    !repeats &&
    !!parent &&
    parent.repeatFrequency !== 'none' &&
    !tasks.some((t) => t.parentTaskId === id);
  const takesMissed = endsHabit && parent.status === 'pending' && isOver(parent);

  // Deleting one of a habit skips that day only. The habit may not carry on: a
  // missed day can be of one that was set to once since.
  const confirmRemove = () =>
    Alert.alert(
      `Delete this ${noun}?`,
      isGoal
        ? 'Its tasks, streak and reflections go with it. This can’t be undone.'
        : repeats
          ? 'Only this one goes, and it can’t be undone. The habit itself stays as it is.'
          : takesMissed
            ? 'The habit ends here, and the unanswered days right before it go too. This can’t be undone.'
            : endsHabit
              ? 'The habit ends here. This can’t be undone.'
              : 'This can’t be undone.',
      [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: remove },
      ],
    );

  return (
    <Screen scroll avoidKeyboard>
      <Header
        eyebrow={adding ? 'new task' : `edit ${noun}`}
        title={adding ? 'Add a task.' : isGoal ? 'Reshape the goal.' : 'Reshape the task.'}
        onBack={() => router.back()}
        backDisabled={busy}
      />

      {/* Nothing in the form takes a tap while saving: it would look chosen
          and not be sent. */}
      <View
        pointerEvents={busy ? 'none' : 'auto'}
        style={{ gap: space['4'], marginBottom: space['6'] }}
      >
        <Field
          label={isGoal ? 'The goal' : 'The task'}
          value={title}
          onChangeText={setText('title')}
          maxLength={255}
          disabled={busy}
          style={styles.noMargin}
        />
        <Field
          label="Detail"
          value={description}
          onChangeText={setText('description')}
          multiline
          maxLength={2000}
          disabled={busy}
          style={styles.noMargin}
        />
        {canRepeat ? (
          <RepeatField value={repeat} onChange={setRepeat} existing={!adding} />
        ) : null}
        {goal ? (
          <>
            {DEAL_KEYS.map((key) => (
              <Field
                key={key}
                label={DEAL_LABELS[key]}
                value={texts[key] ?? goal[key] ?? ''}
                onChangeText={setText(key)}
                multiline
                maxLength={TEXT_MAX}
                disabled={busy}
                style={styles.noMargin}
              />
            ))}
            <View>
              <DeadlineField value={day} onChange={setDeadline} />
              {day ? (
                <Button
                  label="Remove the deadline"
                  variant="link"
                  onPress={() => setDeadline('')}
                  disabled={busy}
                />
              ) : null}
            </View>
            {/* Not on a goal they let go: it would read as money owed. */}
            {goal.status === 'archived' ? null : (
              <StakeField
                on={onLine}
                onToggle={setStakeOn}
                amount={amount}
                onChange={setStake}
                refused={stakeRefused}
                disabled={busy}
              />
            )}
            <View style={{ gap: space['2'] }}>
              <Text variant="eyebrow">WHO HOLDS YOU TO THIS</Text>
              {PERSONALITIES.map((p) => (
                <Card
                  key={p.slug}
                  selected={p.slug === (mentor ?? goalMentor)}
                  onPress={() => setMentor(p.slug)}
                  accessibilityLabel={`${p.name}, ${p.role}`}
                  style={{ padding: space['3'] }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: space['3'] }}>
                    <MentorAvatar mentor={p.slug} size={36} decorative />
                    <View style={styles.flex}>
                      <Text variant="title">{p.name}</Text>
                      <Text variant="muted">{p.role}</Text>
                    </View>
                  </View>
                </Card>
              ))}
            </View>
            {pushLevel > 0 ? (
              <View style={{ gap: space['2'] }}>
                <Text variant="eyebrow">PUSH HARDER</Text>
                <Text accessibilityLiveRegion="polite">
                  {easedOff
                    ? 'Back to normal once you save.'
                    : `You asked your mentor to push harder on this goal. It's at ${pushLevel} of ${PUSH_MAX}.`}
                </Text>
                <Button
                  label={easedOff ? 'Keep pushing' : 'Ease off'}
                  variant="secondary"
                  onPress={() => setEasedOff((e) => !e)}
                  disabled={busy}
                />
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {error ? (
        <Text
          variant="muted"
          color="dangerColor"
          accessibilityLiveRegion="polite"
          role="alert"
          style={{ marginBottom: space['3'] }}
        >
          {error}
        </Text>
      ) : null}
      {/* The amount can be off the screen from here. The field reads it out. */}
      {stakeRefused && badStake ? (
        <Text variant="muted" color="dangerColor" style={{ marginBottom: space['3'] }}>
          {badStake}
        </Text>
      ) : null}
      <Button
        label={adding ? 'Add it' : 'Save'}
        onPress={save}
        loading={busy}
        disabled={busy || !title.trim()}
      />
      {/* By Save, as in the wizard: at the field it would move the box while
          someone clears the old name to type a new one. */}
      {title.trim() ? null : (
        <Text variant="muted" style={{ textAlign: 'center', marginTop: space['2'] }}>
          Give the {noun} a name first.
        </Text>
      )}
      {adding ? null : (
        <Button
          label={`Delete this ${noun}`}
          variant="link"
          onPress={confirmRemove}
          disabled={busy}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  noMargin: { marginBottom: 0 }, // the form's gap spaces the fields
});
