import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  RefreshControl,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';

import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { StackNavigationProp } from '@react-navigation/stack';
import { ParamListBase } from '@react-navigation/native';
import { addDays, differenceInCalendarDays, format, parseISO, startOfWeek } from 'date-fns';

import { Button, Card, Header, Screen, Text } from '@/components/ui';
import CompletionSheet, { CompletionSheetHandle } from '@/components/CompletionSheet';
import DidYouDoIt from '@/components/DidYouDoIt';
import ExplanationSheet, { ExplanationSheetHandle } from '@/components/ExplanationSheet';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useGoals, useSetGoalStatus } from '@/hooks/useGoals';
import { useMentors } from '@/hooks/useMentors';
import { useTasks } from '@/hooks/useTasks';
import { useCompleteTask } from '@/hooks/useCompleteTask';
import { useExplainTask } from '@/hooks/useExplainTask';
import { DEAL_KEYS, DEAL_LABELS } from '@/constants/Goals';
import { ROUTE_NAMES } from '@/constants/Routes';
import { ApiGoal, GoalStatus, Mentor, TaskItem } from '@/models';

const STATUS_ORDER: Record<GoalStatus, number> = {
  active: 0,
  paused: 1,
  completed: 2,
  archived: 3,
};

/** The words the user picked, not the stored enum ("archived" is Let it go). */
const GOAL_STATUS_LABEL: Record<GoalStatus, string> = {
  active: 'active',
  paused: 'paused',
  completed: 'done',
  archived: 'let go',
};

/** The banner a goal that's not in play shows above its tasks. */
const AWAY_COPY: Partial<Record<GoalStatus, { title: string; body: string; cta: string }>> = {
  paused: {
    title: 'Paused',
    body: 'Off your today screen, and your mentor stays quiet about it. Nothing is lost.',
    cta: 'Resume this goal',
  },
  archived: {
    title: 'You let this one go',
    body: 'No tasks, no nudges. Its history stays here if you want it back.',
    cta: 'Bring it back',
  },
};

// Calendar days as "YYYY-MM-DD", like the server's dueOn, so they compare as
// strings. The device's zone is the user's zone (useTimezoneSync).
const ymd = (d: Date) => format(d, 'yyyy-MM-dd');

const isLater = (task: TaskItem, today: string) => !!task.dueOn && task.dueOn > today;

/** Days from `today` to the task's own day; undefined when it has none. */
const daysAway = (task: TaskItem, today: string) =>
  task.dueOn ? differenceInCalendarDays(parseISO(task.dueOn), parseISO(today)) : undefined;

/** The task's day in words. The days of a daily task all share one name. */
const dayWords = (task: TaskItem, today: string): string | null => {
  if (!task.dueOn) return null;
  const near: Record<number, string> = { [-1]: 'yesterday', 0: 'today', 1: 'tomorrow' };
  return (
    near[daysAway(task, today)!] ??
    parseISO(task.dueOn).toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
  );
};

/** How often it comes back: "Tue and Thu", "Daily"; nothing for a one-off. */
const rhythmWords = ({ repeatDays, repeatFrequency }: TaskItem): string | null => {
  if (!repeatDays?.length) {
    return { none: null, daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[repeatFrequency];
  }
  // January 1, 2024 was a Monday, day 1.
  const names = repeatDays.map((d) => format(new Date(2024, 0, d), 'EEE'));
  const last = names.pop();
  return names.length ? `${names.join(', ')} and ${last}` : `${last}`;
};

/** The newest one of a habit's days, which alone says how it goes on. */
const newestOf = (task: TaskItem, tasks: TaskItem[]): TaskItem => {
  const next = tasks.find((t) => t.parentTaskId === task.id);
  return next ? newestOf(next, tasks) : task;
};

/** A day of a habit that was set to once since, with that last one given too. */
const isEnded = (task: TaskItem, tasks: TaskItem[]): boolean => {
  const last = newestOf(task, tasks);
  return last !== task && last.repeatFrequency === 'none' && last.status !== 'pending';
};

/** "50" and "1,250.50": cents both or not at all. */
const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });

// ponytail: cut by characters, not measured lines, so whether there is more to
// read never depends on the text size. A text of many short lines runs taller.
const DEAL_PREVIEW = 140;
const preview = (text: string) =>
  [...text].slice(0, DEAL_PREVIEW).join('').replace(/\s+\S*$/, '') + '…';

/** What the user wrote when they set the goal; nothing when they wrote nothing. */
function Deal({ goal }: { goal: ApiGoal }) {
  const { space } = useAppTheme();
  const [open, setOpen] = useState(false);
  const written = DEAL_KEYS.flatMap((key) => {
    const text = goal[key]?.trim();
    return text ? [{ key, text }] : [];
  });
  // Not once it's let go: "you forfeit" would read as money owed, and none moves.
  const stake =
    goal.status !== 'archived' && goal.stakeAmount && goal.stakeAmount > 0
      ? goal.stakeAmount
      : null;
  // Its calendar day, as goal edit writes it.
  const deadline = goal.deadline
    ? parseISO(goal.deadline.slice(0, 10)).toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;
  if (!written.length && !stake && !deadline) return null;
  const long = written.some(({ text }) => [...text].length > DEAL_PREVIEW);
  return (
    <Card style={{ gap: space['3'], marginBottom: space['3'] }}>
      {written.map(({ key, text }) => (
        <View key={key} style={{ gap: space['1'] }}>
          <Text variant="eyebrow" color={key === 'failureText' ? 'primary' : 'textMuted'}>
            {DEAL_LABELS[key]}
          </Text>
          <Text>{open || [...text].length <= DEAL_PREVIEW ? text : preview(text)}</Text>
        </View>
      ))}
      {deadline ? (
        <View style={{ gap: space['1'] }}>
          <Text variant="eyebrow">DEADLINE</Text>
          <Text>{deadline}</Text>
        </View>
      ) : null}
      {stake ? (
        <View style={{ gap: space['1'] }}>
          <Text variant="eyebrow">ON THE LINE</Text>
          <Text>{`You forfeit ${money(Number(stake))} if you quit`}</Text>
          <Text variant="muted">A promise to yourself. No money moves.</Text>
        </View>
      ) : null}
      {long ? (
        <Button
          label={open ? 'show less' : 'read all of it'}
          variant="link"
          onPress={() => setOpen((o) => !o)}
        />
      ) : null}
    </Card>
  );
}

export default function GoalListScreen() {
  const { colors, space, radius } = useAppTheme();
  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();

  const { goals: allGoals, loading: goalsLoading, error: goalsError, refetch: refetchGoals } = useGoals();
  const { mentors } = useMentors();
  const { setStatus, updating: updatingStatus } = useSetGoalStatus();
  // What you're working on first; paused, then let-go goals below it.
  const goals = useMemo(
    () =>
      [...allGoals].sort(
        (a: ApiGoal, b: ApiGoal) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
      ),
    [allGoals],
  );

  // Drill from the goals list into a single goal's task list. Tasks (and the
  // completion sheets) are scoped to whichever goal is selected — `useTasks`
  // stays disabled until one is.
  // Held by id and read from the goals list, so an edit shows up here at once
  // and a deleted goal drops back to the list instead of a stale copy.
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const selectedGoal = useMemo(
    () => goals.find((g: ApiGoal) => g.id === selectedGoalId) ?? null,
    [goals, selectedGoalId],
  );
  const { tasks, loading, error, refetch } = useTasks(selectedGoal?.id ?? null);
  // Only a pull: every answer refetches the list too, and a spinner for that
  // pushed it down under the user's finger.
  const [pulling, setPulling] = useState(false);
  const pull = async () => {
    setPulling(true);
    await Promise.all([refetchGoals(), selectedGoal && refetch()]);
    setPulling(false);
  };
  const refreshControl = (
    <RefreshControl refreshing={pulling} onRefresh={pull} tintColor={colors.textMuted} />
  );

  // On the WG roster `slug === personalityId`, so the goal's mentor slug is the
  // personality the completion sheets should react in. Null when it
  // isn't known; the sheets then say "your mentor".
  const personalityId = useMemo(() => {
    if (!selectedGoal?.mentorId) return null;
    return mentors.find((m: Mentor) => m.id === selectedGoal.mentorId)?.slug ?? null;
  }, [mentors, selectedGoal]);

  // The tab stays mounted overnight, and "tomorrow" has to become answerable in
  // the morning, or at midnight itself with the page open. Read on every render:
  // a tap on the today screen can come before the clock is looked at again.
  const today = ymd(new Date());
  const [, setToday] = useState(today);
  useEffect(() => {
    const check = () => setToday(ymd(new Date()));
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    const timer = setInterval(check, 60_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  // A paused or let-go goal's tasks are history until it's back in play, and
  // the next occurrence of a repeating task exists before its day comes.
  const goalInPlay = selectedGoal?.status === 'active';
  const canAnswer = (task: TaskItem) =>
    task.status === 'pending' && goalInPlay && !isLater(task, today);

  // Misses already recorded this week for the selected goal (Monday-start, the
  // weekly-review convention). From the 3rd miss on, the explanation sheet goes
  // on to the seriousness check whatever the reason — "3RD MISS THIS WEEK"
  // (screen 11).
  // By the task's own day: updatedAt moves whenever an old miss is edited.
  const missCountThisWeek = useMemo(() => {
    const weekStart = ymd(startOfWeek(parseISO(today), { weekStartsOn: 1 }));
    return tasks.filter(
      (t: TaskItem) => t.status === 'skipped' && !!t.dueOn && t.dueOn >= weekStart,
    ).length;
  }, [tasks, today]);

  // A task without an id is a new one for that goal.
  const openEdit = (kind: 'goal' | 'task', id?: string, goalId?: string) =>
    navigation.navigate(ROUTE_NAMES.GOAL.self as any, {
      screen: ROUTE_NAMES.GOAL.GOAL_EDIT_SCREEN,
      params: { kind, id, goalId },
    });

  const startNewGoal = () =>
    navigation.navigate(ROUTE_NAMES.GOAL.self as any, {
      screen: ROUTE_NAMES.GOAL.GOAL_CREATE_SCREEN,
    });

  const [activeTask, setActiveTask] = useState<TaskItem | null>(null);
  // The task a sheet is acting on, held in a ref so the submit handler can't be
  // defeated by `activeTask` state being cleared out from under the open sheet.
  const actingTaskRef = useRef<TaskItem | null>(null);
  // Screen 08 — the full-screen "Did you do it?" moment a pending task tap
  // opens before either sheet. Yes → CompletionSheet (09) · Not today →
  // ExplanationSheet (10).
  const [askTask, setAskTask] = useState<TaskItem | null>(null);
  const completionRef = useRef<CompletionSheetHandle>(null);
  const explanationRef = useRef<ExplanationSheetHandle>(null);

  // Whether each sheet is showing the resources. An earlier or later answer can
  // still be on its way, and one with no reaction must not close them. A ref:
  // the callback of an answer already sent is from an older render.
  const inCrisis = useRef({ complete: false, explain: false });
  // Whether the seriousness check follows the answer last sent.
  const asks = useRef(false);
  // Nor may one for an earlier task: they are writing about the next one there.
  const isActing = (taskId: string) => actingTaskRef.current?.id === taskId;

  const {
    complete,
    submittingId: completingId,
    mentorReaction: completionReaction,
    safetyFlag: completionSafety,
    clearReaction: clearCompletionReaction,
  } = useCompleteTask((taskId, hasReaction) => {
    if (!hasReaction && !inCrisis.current.complete && isActing(taskId)) {
      completionRef.current?.close(true);
    }
    // If hasReaction: sheet stays open to show reaction; user taps Done to close
  });

  const {
    explain,
    submittingId: explainingId,
    recorded: explained,
    mentorReaction: explanationReaction,
    safetyFlag: explanationSafety,
    pushHarder,
    clearReaction: clearExplanationReaction,
  } = useExplainTask((taskId, hasReaction, recorded) => {
    // The seriousness check comes without a reaction too (the daily AI limit).
    const asking = recorded && asks.current;
    if (!hasReaction && !asking && !inCrisis.current.explain && isActing(taskId)) {
      explanationRef.current?.close(true);
    }
  });

  inCrisis.current = { complete: completionSafety, explain: explanationSafety };

  // The sheet can be closed, and the goal or the tab left, before the server has
  // read the words. If they read as a crisis the sheet comes back up by itself;
  // where that can't be seen, say it over whatever they are looking at.
  const showResources = (
    text: string | null,
    sheet: React.RefObject<CompletionSheetHandle | null>,
    other: React.RefObject<CompletionSheetHandle | null>,
  ) => {
    other.current?.close();
    const covered = askTask || answerTimer.current || !navigation.isFocused();
    if (!sheet.current || covered) Alert.alert('You matter more than any goal', text ?? undefined);
  };
  useEffect(() => {
    if (explanationSafety) showResources(explanationReaction, explanationRef, completionRef);
  }, [explanationSafety]);
  useEffect(() => {
    if (completionSafety) showResources(completionReaction, completionRef, explanationRef);
  }, [completionSafety]);

  // Reset state on OPEN, never on gorhom's onClose — that callback fires
  // spuriously (incl. several times on mount), so tying cleanup to it wiped the
  // acting task out from under the open sheet.
  //
  // The sheet opens one frame after the clear. Clearing and expanding in the
  // same handler let the expand animation start before the cleared state had
  // rendered, so a sheet could open on the previous task's mentor reaction.
  //
  // The other sheet may still be up with the resources of an earlier answer,
  // which an alert has shown since: two would lie over each other.
  const openComplete = (task: TaskItem) => {
    explanationRef.current?.close();
    clearCompletionReaction();
    actingTaskRef.current = task;
    setActiveTask(task);
    requestAnimationFrame(() => completionRef.current?.open());
  };

  const openExplain = (task: TaskItem) => {
    completionRef.current?.close();
    clearExplanationReaction();
    actingTaskRef.current = task;
    setActiveTask(task);
    requestAnimationFrame(() => explanationRef.current?.open());
  };

  // Let the full-screen modal finish fading before the bottom sheet animates
  // in, so the two transitions don't fight.
  //
  // First answer wins. `setAskTask(null)` only hides the modal on the next
  // render, so "Yes" then "Not today" inside 200 ms used to schedule both
  // timers, open both sheets, and race complete() against explain() on the
  // same task. The timer is also cleared on unmount.
  const answerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (answerTimer.current) clearTimeout(answerTimer.current);
    },
    [],
  );
  const answer = (task: TaskItem, open: (t: TaskItem) => void) => {
    if (answerTimer.current) return;
    setAskTask(null);
    answerTimer.current = setTimeout(() => {
      answerTimer.current = null;
      open(task);
    }, 200);
  };
  // Today-screen tap: `?goalId&taskId` drills into the goal, then opens that
  // task's answer moment once its tasks load. Params are cleared after use so
  // coming back to the tab doesn't re-open it; the next tap sets them again.
  const { goalId: linkGoalId, taskId: linkTaskId } =
    useLocalSearchParams<{ goalId?: string; taskId?: string }>();
  useEffect(() => {
    if (!linkGoalId) return;
    // A sheet still up asks about the goal they were on, and acts on the one
    // that's selected.
    if (linkGoalId !== selectedGoalId) {
      completionRef.current?.close();
      explanationRef.current?.close();
    }
    setSelectedGoalId(linkGoalId);
    if (goals.some((g: ApiGoal) => g.id === linkGoalId)) return;
    // Set on another device since the list was fetched: look once more, then
    // forget the link, so that the next tap asks again.
    let current = true;
    void refetchGoals().then(({ data }) => {
      if (!current || data?.some((g) => g.id === linkGoalId)) return;
      setSelectedGoalId((id) => (id === linkGoalId ? null : id));
      router.setParams({ goalId: undefined, taskId: undefined });
    });
    return () => {
      current = false;
    };
  }, [linkGoalId]);
  useEffect(() => {
    const task = linkTaskId && tasks.find((t: TaskItem) => t.id === linkTaskId);
    if (!task) return;
    if (canAnswer(task)) setAskTask(task);
    router.setParams({ goalId: undefined, taskId: undefined });
  }, [linkTaskId, tasks]);

  const answerYes = (task: TaskItem) => answer(task, openComplete);
  const answerNotToday = (task: TaskItem) => answer(task, openExplain);

  // Memoized so the list row renderers below can be stable callbacks.
  const s = useMemo(
    () =>
      StyleSheet.create({
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: space['6'],
    },
    list: { paddingHorizontal: space['5'], paddingVertical: space['4'], flexGrow: 1 },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: space['4'],
      marginBottom: space['3'],
    },
    goalCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space['3'],
    },
    chevron: { marginLeft: 'auto' },
    taskCard: { flexDirection: 'row', alignItems: 'flex-end', padding: 0 },
    taskBody: { flex: 1, padding: space['4'] },
    taskEdit: { padding: space['4'] },
    statusBadge: {
      alignSelf: 'flex-start',
      paddingHorizontal: space['2'],
      paddingVertical: 2,
      borderRadius: radius.sm,
      marginTop: space['1'],
      marginBottom: space['3'],
    },
    goalStatusBadge: {
      alignSelf: 'flex-start',
      paddingHorizontal: space['2'],
      paddingVertical: 2,
      borderRadius: radius.sm,
      marginTop: space['2'],
      backgroundColor: colors.canvas,
    },
    pausedBadge: { backgroundColor: colors.notificationInfo },
    awayCard: { opacity: 0.7, borderStyle: 'dashed', borderWidth: 1 },
    awayBanner: {
      marginBottom: space['5'],
      padding: space['4'],
      borderRadius: radius.lg,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: colors.border,
      backgroundColor: colors.canvas,
      gap: space['2'],
    },
    lifecycleRow: {
      flexDirection: 'row',
      justifyContent: 'center',
      gap: space['5'],
      paddingVertical: space['4'],
    },
    retryBtn: {
      marginTop: space['3'],
      paddingVertical: space['3'],
      paddingHorizontal: space['5'],
      borderRadius: radius.pill,
      backgroundColor: colors.primary,
    },
    backRow: {
      paddingHorizontal: space['5'],
      paddingTop: space['2'],
      paddingBottom: space['1'],
    },
      }),
    [colors, space, radius],
  );

  // ── Goal card (list level) ──
  // useCallback: both FlatLists got a new renderItem identity on every render
  // of a screen that also holds two sheets and a modal.
  const renderGoal = useCallback(({ item }: { item: ApiGoal }) => {
    const away = item.status !== 'active';
    return (
    <TouchableOpacity
      // A goal that's out of play reads as such at a glance: dimmed card,
      // dashed edge, and its status in words.
      style={[s.card, s.goalCard, away && s.awayCard]}
      onPress={() => setSelectedGoalId(item.id)}
      accessibilityRole="button"
      accessibilityLabel={
        away
          ? `Open goal ${item.title}, ${GOAL_STATUS_LABEL[item.status]}`
          : `Open goal ${item.title}`
      }
    >
      <View style={{ flex: 1 }}>
        <Text variant="title" color={away ? 'textMuted' : 'text'} numberOfLines={2}>
          {item.title}
        </Text>
        {item.description ? (
          <Text variant="muted" numberOfLines={2} style={{ marginTop: space['1'] }}>
            {item.description}
          </Text>
        ) : null}
        <View style={[s.goalStatusBadge, item.status === 'paused' && s.pausedBadge]}>
          <Text variant="eyebrow" color={item.status === 'paused' ? 'text' : 'textMuted'}>
            {GOAL_STATUS_LABEL[item.status] ?? item.status}
          </Text>
        </View>
      </View>
      <Text variant="title" color="textMuted" style={s.chevron}>
        ›
      </Text>
    </TouchableOpacity>
    );
  }, [s, space]);

  // ── Task card (drilled-in level) ──
  const renderTask = useCallback(({ item }: { item: TaskItem }) => {
    const answerable = canAnswer(item);
    const day = dayWords(item, today);
    // Not on the ones already answered: there it says nothing about that day.
    const rhythm = item.status === 'pending' ? rhythmWords(newestOf(item, tasks)) : null;
    // Yesterday's is still open on the today screen, and a one-off nobody
    // answered moves to today.
    const missed =
      answerable && item.repeatFrequency !== 'none' && (daysAway(item, today) ?? 0) < -1;
    const spokenState = missed
      ? 'missed'
      : { pending: null, completed: 'done', skipped: 'skipped' }[item.status];
    const badgeColor =
      item.status === 'completed'
        ? colors.notificationSuccess
        : item.status === 'skipped'
        ? colors.notificationInfo
        : colors.canvas;

    // An answerable task opens the screen-08 "Did you do it?" moment — the binary
    // lives there, not on inline row buttons (flow ④ interception). Any other is
    // only read: as a disabled button VoiceOver called it dimmed.
    const spoken = [
      answerable ? `Answer for ${item.title}` : item.title,
      spokenState,
      day,
      rhythm,
    ]
      .filter(Boolean)
      .join(', ');
    const body = (
      <>
        <Text variant="title">{item.title}</Text>
        {item.description ? (
          <Text variant="muted" style={{ marginTop: space['1'] }}>
            {item.description}
          </Text>
        ) : null}

        {rhythm ? (
          <Text variant="muted" style={{ marginTop: space['1'] }}>
            {rhythm}
          </Text>
        ) : null}

        <View style={[s.statusBadge, { backgroundColor: badgeColor }]}>
          <Text variant="eyebrow" color="text">
            {missed ? 'missed' : item.status}
          </Text>
        </View>

        <Text variant="eyebrow" color="textMuted">
          {[day, answerable && 'tap to answer ›'].filter(Boolean).join(' · ')}
        </Text>
      </>
    );
    return (
      <View style={[s.card, s.taskCard]}>
        {answerable ? (
          <TouchableOpacity
            style={s.taskBody}
            onPress={() => setAskTask(item)}
            accessibilityRole="button"
            accessibilityLabel={spoken}
          >
            {body}
          </TouchableOpacity>
        ) : (
          <View style={s.taskBody} accessible accessibilityLabel={spoken}>
            {body}
          </View>
        )}
        {/* Beside the row's button, not in it: VoiceOver reads a button as one
            thing and never reached this. */}
        <TouchableOpacity
          style={s.taskEdit}
          onPress={() => openEdit('task', item.id, item.goalId)}
          accessibilityRole="button"
          accessibilityLabel={[`Edit ${item.title}`, day].filter(Boolean).join(', ')}
        >
          <Text variant="eyebrow" color="textMuted">
            edit
          </Text>
        </TouchableOpacity>
      </View>
    );
  }, [s, space, colors, goalInPlay, tasks, today]);

  // ── Drilled-in view: one goal's tasks ──
  if (selectedGoal) {
    const away = AWAY_COPY[selectedGoal.status];
    // On a paused or let-go goal nothing is waiting: only its history is listed,
    // and the rest comes back with the goal.
    const listed = goalInPlay ? tasks : tasks.filter((t: TaskItem) => t.status !== 'pending');
    const letGo = () =>
      Alert.alert(
        'Let this goal go?',
        'It leaves today and your mentor stops nudging you about it. You can bring it back from Goals.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Let it go',
            style: 'destructive',
            onPress: () => setStatus(selectedGoal.id, 'archived'),
          },
        ],
      );
    // Pause / Let it go aren't only for the 3rd miss: you can step away from
    // a goal whenever you choose to.
    const lifecycleControls = goalInPlay ? (
      <View style={s.lifecycleRow}>
        <Button
          label="pause this goal"
          variant="link"
          onPress={() => setStatus(selectedGoal.id, 'paused')}
          disabled={updatingStatus}
        />
        <Button label="let it go" variant="link" onPress={letGo} disabled={updatingStatus} />
      </View>
    ) : null;

    return (
      <>
        <Screen padded={false} edges={['top']}>
          <View style={s.backRow}>
            <TouchableOpacity
              onPress={() => setSelectedGoalId(null)}
              accessibilityRole="button"
              accessibilityLabel="Back to goals"
            >
              <Text variant="label" color="textMuted">
                ‹ goals
              </Text>
            </TouchableOpacity>
          </View>
          <FlatList
            key={selectedGoal.id}
            data={error ? [] : listed}
            keyExtractor={(t) => t.id}
            renderItem={renderTask}
            contentContainerStyle={[s.list, { paddingTop: 0 }]}
            refreshControl={refreshControl}
            ListHeaderComponent={
              // The title and the banner scroll with the tasks: a title may be 255
              // characters, which on its own filled the page.
              <>
                <Header
                  title={selectedGoal.title}
                  eyebrow="your goal"
                  right={
                    <TouchableOpacity
                      onPress={() => openEdit('goal', selectedGoal.id)}
                      accessibilityRole="button"
                      accessibilityLabel="Edit this goal"
                      hitSlop={12}
                    >
                      <Text variant="label" color="textMuted">
                        edit
                      </Text>
                    </TouchableOpacity>
                  }
                />
                {away ? (
                  <View style={s.awayBanner} accessibilityRole="summary">
                    <Text variant="title">{away.title}</Text>
                    <Text variant="muted">{away.body}</Text>
                    <Button
                      label={away.cta}
                      onPress={() => setStatus(selectedGoal.id, 'active')}
                      loading={updatingStatus}
                      disabled={updatingStatus}
                    />
                  </View>
                ) : null}
                <Deal goal={selectedGoal} />
                {goalInPlay ? (
                  <Button
                    label="Add a task"
                    variant="secondary"
                    onPress={() => openEdit('task', undefined, selectedGoal.id)}
                    style={{ marginBottom: space['3'] }}
                  />
                ) : null}
              </>
            }
            ListEmptyComponent={
              loading ? (
                <View style={s.center}>
                  <ActivityIndicator size="small" color={colors.text} />
                </View>
              ) : error ? (
                <View style={s.center}>
                  <Text variant="body" style={{ textAlign: 'center' }}>
                    {error}
                  </Text>
                  <TouchableOpacity style={s.retryBtn} onPress={() => refetch()} accessibilityRole="button">
                    <Text variant="label" color="white">
                      Retry
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : away ? null : (
                <View style={s.center}>
                  <Text variant="display" style={{ textAlign: 'center', marginBottom: space['2'] }}>
                    no tasks yet.
                  </Text>
                  <Text variant="muted" style={{ textAlign: 'center' }}>
                    This goal has no tasks to work on right now.
                  </Text>
                </View>
              )
            }
            ListFooterComponent={loading || error ? null : lifecycleControls}
          />

          <DidYouDoIt
            visible={!!askTask}
            taskTitle={askTask?.title}
            taskDay={askTask?.dueOn}
            personalityId={personalityId}
            onYes={() => askTask && answerYes(askTask)}
            onNotToday={() => askTask && answerNotToday(askTask)}
            onDismiss={() => setAskTask(null)}
          />
        </Screen>

        {/* Beside the page, not in it: it starts below the clock, and the dimming
            behind an open sheet stopped there. */}
        <CompletionSheet
          ref={completionRef}
          taskTitle={activeTask?.title}
          personalityId={personalityId}
          submitting={!!activeTask && completingId === activeTask.id}
          mentorReaction={completionReaction}
          safetyFlag={completionSafety}
          onSubmit={(payload) => {
            const t = actingTaskRef.current;
            if (t) complete(t.id, payload, t.dueOn);
          }}
          onClose={() => completionRef.current?.close()}
        />

        <ExplanationSheet
          ref={explanationRef}
          taskTitle={activeTask?.title}
          taskDay={activeTask?.dueOn}
          notTomorrow={
            activeTask?.repeatFrequency === 'weekly' ||
            activeTask?.repeatFrequency === 'monthly' ||
            // They deleted tomorrow's: the next one is there already, further on,
            // or, after a change of how often, comes with the next hourly job.
            (activeTask?.repeatFrequency === 'daily' &&
              !!activeTask.deletedDays?.includes(ymd(addDays(parseISO(today), 1)))) ||
            (!!activeTask &&
              tasks.some(
                (t: TaskItem) => t.parentTaskId === activeTask.id && daysAway(t, today) !== 1,
              ))
          }
          ended={!!activeTask && isEnded(activeTask, tasks)}
          costText={selectedGoal.costText}
          benefitText={selectedGoal.benefitText}
          personalityId={personalityId}
          submitting={!!activeTask && explainingId === activeTask.id}
          recorded={explained}
          mentorReaction={explanationReaction}
          safetyFlag={explanationSafety}
          missCountThisWeek={missCountThisWeek}
          onSubmit={(payload, asksNext) => {
            const t = actingTaskRef.current;
            asks.current = asksNext;
            if (t) explain(t.id, payload, t.dueOn);
          }}
          onGoalAction={(action) =>
            action === 'push'
              ? pushHarder(selectedGoal)
              : setStatus(selectedGoal.id, action === 'pause' ? 'paused' : 'archived')
          }
          onClose={() => explanationRef.current?.close()}
        />
      </>
    );
  }

  // ── List view: the user's goals ──
  return (
    <Screen padded={false} edges={['top']}>
      <Header
        title="goals"
        eyebrow="what you're chasing"
        style={{ paddingHorizontal: space['5'], marginBottom: space['3'] }}
      />

      <View style={{ paddingHorizontal: space['5'], marginBottom: space['4'] }}>
        <Button label="+ New goal" onPress={startNewGoal} />
      </View>

      {goalsLoading ? (
        <View style={s.center}>
          <ActivityIndicator size="small" color={colors.text} />
        </View>
      ) : goalsError ? (
        <View style={s.center}>
          <Text variant="body" style={{ textAlign: 'center' }}>
            {goalsError}
          </Text>
          <TouchableOpacity style={s.retryBtn} onPress={refetchGoals} accessibilityRole="button">
            <Text variant="label" color="white">
              Retry
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={goals}
          keyExtractor={(g) => g.id}
          renderItem={renderGoal}
          contentContainerStyle={s.list}
          refreshControl={refreshControl}
          ListEmptyComponent={
            <View style={s.center}>
              <Text variant="display" style={{ textAlign: 'center', marginBottom: space['2'] }}>
                nothing yet.
              </Text>
              <Text variant="muted" style={{ textAlign: 'center' }}>
                Set up your first goal with a mentor and it'll land here.
              </Text>
            </View>
          }
        />
      )}
    </Screen>
  );
}
