/**
 * Goal creation ② · AI DRAFT (Hi-Fi flow ② · screen 05, step 2/3).
 * The LLM proposes the goal as cost / benefit / failure; the user edits, it
 * doesn't author. The FAILURE card uses the rust accent so the stake is
 * visible, and an optional stake toggle puts something concrete on the line.
 * Reskinned onto the warm-paper ui/ primitives (U5).
 */
import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { router, useNavigation, useLocalSearchParams } from 'expo-router';
import { StackNavigationProp } from '@react-navigation/stack';
import { ParamListBase, usePreventRemove } from '@react-navigation/native';

import { Button, Card, Field, Header, Icon, Screen, StepDots, Text, TextInput } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import { useGoalProposal } from '@/hooks/useGoalProposal';
import { useProfile } from '@/hooks/useProfile';
import { useCheckInHour } from '@/hooks/useCheckInHour';
import { formatHour } from '@/helpers';
import CheckInHours from '@/components/CheckInHours';
import { ROUTE_NAMES } from '@/constants/Routes';
import Skeleton from '@/components/Common/Skeleton';
import RepeatField, { repeatRule, toRepeat } from '@/components/RepeatField';
import { track } from '@/services/observability';
import { CATEGORIES, DEAL_LABELS, optCategory } from '@/constants/Goals';

type Category = (typeof CATEGORIES)[number];

type FieldKey = 'title' | 'description' | 'costText' | 'benefitText' | 'failureText' | 'deadline';

// CreateGoalDto's limits: longer text is a 400 the wizard can't recover from.
const TITLE_MAX = 255;
const DESCRIPTION_MAX = 2000;
export const TEXT_MAX = 1000;
const STAKE_MAX = 99_999_999.99;

const SKIP_TITLE_MAX = 80;
/** Step 1's text as a title: all of it, or up to the last sentence or word that fits. */
const skipTitle = (raw: string): string => {
  const text = [...raw.trim().replace(/\s+/g, ' ')];
  if (text.length <= SKIP_TITLE_MAX) return text.join('');
  const head = text.slice(0, SKIP_TITLE_MAX + 1).join('');
  // Not a full stop in the first few words: "Dr. Shah says…".
  const sentence = head.match(/^.{20,}[.!?](?= )/)?.[0].replace(/\.$/, '');
  return sentence ?? head.replace(/\s+\S*$/, '');
};

function EditableField({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
  accent = false,
  multiline = true,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  placeholder?: string;
  accent?: boolean;
  multiline?: boolean;
}) {
  const { colors, space, radius, fonts, fontSizes } = useAppTheme();
  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color={accent ? 'primary' : 'textMuted'}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        maxLength={maxLength}
        multiline={multiline}
        // A long text grows the page; scrolling inside, it kept every swipe.
        scrollEnabled={multiline ? false : undefined}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        accessibilityLabel={label}
        style={{
          fontFamily: fonts.sans,
          fontSize: fontSizes.base,
          // On one line it only pushes the text down, more the larger the text.
          ...(multiline && { lineHeight: fontSizes.base * 1.45 }),
          color: colors.text,
          backgroundColor: colors.canvas,
          borderRadius: radius.md,
          borderWidth: accent ? 1.5 : StyleSheet.hairlineWidth,
          borderColor: accent ? colors.primary : colors.border,
          paddingHorizontal: space['4'],
          paddingVertical: space['3'],
          minHeight: multiline ? 56 : 48,
          textAlignVertical: 'top',
        }}
      />
    </View>
  );
}

function FieldSkeleton() {
  const { space } = useAppTheme();
  return (
    <View style={{ gap: space['2'] }}>
      <Skeleton height={10} width="40%" radius={4} />
      <Skeleton height={52} width="100%" radius={10} />
    </View>
  );
}

// The AI's category, shown so the user can confirm or change it. None picked
// → nothing is sent and the server default (power) applies.
function CategoryField({ value, onChange }: { value: Category; onChange: (c: Category) => void }) {
  const { space } = useAppTheme();
  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color="textMuted">
        CATEGORY
      </Text>
      {/* Three equal columns while every word fits its own; at large text a
          card is as wide as its word and the row wraps, so no word is split. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] }}>
        {CATEGORIES.map((c) => (
          <Card
            key={c}
            selected={c === value}
            onPress={() => onChange(c)}
            accessibilityLabel={c}
            style={{ flexGrow: 1, minWidth: '30%', alignItems: 'center', padding: space['3'] }}
          >
            <Text variant="label" style={{ textTransform: 'capitalize' }}>
              {c}
            </Text>
          </Card>
        ))}
      </View>
    </View>
  );
}

// Local-date <-> YYYY-MM-DD (not toISOString, which shifts to UTC and can land
// on the previous day for negative offsets).
const toYmd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = (s: string): Date | null => {
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d);
  return isNaN(dt.getTime()) ? null : dt;
};
const prettyDate = (s: string) =>
  parseYmd(s)?.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }) ?? '';

export function DeadlineField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { colors, space, radius, fonts, fontSizes } = useAppTheme();
  const [open, setOpen] = useState(false);
  const today = new Date();
  // A deadline that has passed opens on today: the picker shows nothing earlier,
  // and OK would have kept the old day while showing another.
  const start = () => {
    const day = parseYmd(value);
    return day && day > today ? day : today;
  };
  const [temp, setTemp] = useState<Date>(start);

  const openPicker = () => {
    setTemp(start());
    setOpen(true);
  };

  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color="textMuted">
        DEADLINE
      </Text>
      <Pressable
        onPress={openPicker}
        accessibilityRole="button"
        accessibilityLabel="Deadline"
        accessibilityValue={{ text: value ? prettyDate(value) : 'not set' }}
      >
        <View
          pointerEvents="none"
          style={{
            backgroundColor: colors.canvas,
            borderRadius: radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            paddingHorizontal: space['4'],
            paddingVertical: space['3'],
            justifyContent: 'center',
            minHeight: 48,
          }}
        >
          <Text
            style={{
              fontFamily: fonts.sans,
              fontSize: fontSizes.base,
              // The font's own, as in the fields beside it.
              lineHeight: undefined,
              color: value ? colors.text : colors.textMuted,
            }}
          >
            {value ? prettyDate(value) : 'Tap to pick a date'}
          </Text>
        </View>
      </Pressable>

      {open && Platform.OS === 'android' && (
        <DateTimePicker
          value={temp}
          mode="date"
          display="calendar"
          minimumDate={today}
          onChange={(e, picked) => {
            setOpen(false);
            // Dismissing also passes a Date; only 'set' is a choice.
            if (e.type === 'set' && picked) onChange(toYmd(picked));
          }}
        />
      )}

      {open && Platform.OS === 'ios' && (
        <Modal transparent animationType="fade">
          <View style={[styles.pickerOverlay, { backgroundColor: colors.overlayBlack }]}>
            <View style={[styles.pickerCard, { backgroundColor: colors.surface }]}>
              <DateTimePicker
                value={temp}
                mode="date"
                display="spinner"
                // iOS gives the wheel a width of its own, at the left of the card.
                style={styles.wheel}
                minimumDate={today}
                onChange={(_e, picked) => picked && setTemp(picked)}
              />
              <View style={styles.pickerActions}>
                <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button">
                  <Text variant="label" color="textMuted">
                    Cancel
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    onChange(toYmd(temp));
                    setOpen(false);
                  }}
              accessibilityRole="button"
                >
                  <Text variant="label">OK</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      )}
    </View>
  );
}

const NO_MONEY_MOVES = 'A promise to yourself. No money moves.';

/** Something on the line, or not. Also on goal edit; the wizard and it each keep the two values. */
export function StakeField({
  on,
  onToggle,
  amount,
  onChange,
  refused,
  disabled = false,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  amount: string;
  onChange: (v: string) => void;
  /** How often the form was not sent because of the stake. */
  refused: number;
  disabled?: boolean;
}) {
  const { colors, space, radius } = useAppTheme();
  // A blank amount is no mistake until the form is sent; the others are at once.
  const shown =
    refused || isTooMuch(amount) || !isPlain(amount) ? stakeProblem(on, amount) : undefined;
  // Field's live region is Android's alone.
  useEffect(() => {
    if (shown && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(shown);
  }, [shown, refused]);
  return (
    <View style={{ gap: space['5'] }}>
      <Pressable
        onPress={() => onToggle(!on)}
        disabled={disabled}
        accessibilityRole="switch"
        accessibilityLabel="Put something on the line"
        accessibilityState={{ checked: on, disabled }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space['3'] }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: radius.sm,
            borderWidth: 1.5,
            borderColor: on ? colors.primary : colors.border,
            backgroundColor: on ? colors.primary : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {on ? <Icon name="check" size={13} color="white" /> : null}
        </View>
        {/* Wraps: at the largest text it ran off the right edge. */}
        <Text variant="label" style={styles.flex}>
          Put something on the line
        </Text>
      </Pressable>

      {on ? (
        <Field
          label="Amount you forfeit if you quit"
          value={amount}
          onChangeText={(v) => onChange(plainNumber(v))}
          disabled={disabled}
          keyboardType="decimal-pad"
          placeholder="e.g. 50"
          // The error takes this line's place: one more line would push the box
          // down behind the keypad while someone types in it. No longer than
          // this line, so that it never wraps onto more.
          description={shown ? undefined : NO_MONEY_MOVES}
          accessibilityHint={NO_MONEY_MOVES}
          errorText={shown}
          style={{ marginBottom: 0 }}
        />
      ) : null}
    </View>
  );
}

/**
 * What was typed, as a plain number: an Arabic or Persian keypad has its own
 * digits. 12,50 is 12.50, but the commas in 1,000 and 1,00,000 only group. What
 * could be read two ways, like 1.250, stays as it is and is refused.
 */
const plainNumber = (v: string) =>
  v
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/\u066b/g, '.')
    .replace(/[\p{L}\p{M}]+\.?/gu, '') // with its full stop: "Rs. 50" is not .50
    .replace(/[^\d.,]/g, '')
    .replace(/,(?=\d{0,2}$)/, '.')
    .replace(/^[1-9]\d{0,2}(,\d{2,3})*,\d{3}(?=\.|$)/, (n) => n.replace(/,/g, ''));

/** Two decimals at most, as it is kept. */
const isPlain = (amount: string) => /^\d*\.?\d{0,2}$/.test(amount);

/** The amount to store; none when it is off or not one that can be kept. The app shows 0 as no stake. */
export const stakeOf = (on: boolean, amount: string): number | null => {
  const n = Number(amount);
  return on && isPlain(amount) && n > 0 && n <= STAKE_MAX ? n : null;
};

const isTooMuch = (amount: string) => Number(amount) > STAKE_MAX;

/** Why a stake that is on can't be saved as it is. */
export const stakeProblem = (on: boolean, amount: string): string | undefined => {
  if (!on || stakeOf(on, amount) !== null) return undefined;
  if (!isPlain(amount)) return 'Write it like 1250 or 1250.50.';
  return isTooMuch(amount)
    ? 'Too much. Keep it under 100 million.'
    : 'Put in an amount, or switch it off.';
};

// The first goal only: when the mentor will turn up. "If notifications are on"
// is true for everyone. The app asks only after the first finished task, and a
// person on their second account here may have said no already. The mentor is
// the profile's, not this goal's, because that is whose voice the push has.
function CheckInField() {
  const { space } = useAppTheme();
  const { mentor } = useProfile();
  const { hour, save } = useCheckInHour();
  const [open, setOpen] = useState(false);
  if (hour === null) return null;
  const line = `${mentor?.name ?? 'Your mentor'} checks in at ${formatHour(hour)}, if notifications are on.`;
  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color="textMuted">
        CHECK-IN
      </Text>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={`${line} Change`}
        accessibilityState={{ expanded: open }}
        hitSlop={8}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space['3'] }}
      >
        <Text style={styles.flex}>{line}</Text>
        <Text variant="label" color="primary">
          Change
        </Text>
      </Pressable>
      {open ? (
        <CheckInHours
          hour={hour}
          onPick={(h) => {
            setOpen(false);
            if (h !== hour) save(h);
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * Warn before a way back loses what was changed on this page; goal edit asks the
 * same. Only on a way back: signing removes the page too, and a sign-out must
 * not wait.
 */
export function useAskBeforeBack(changed: boolean) {
  const navigation = useNavigation();
  usePreventRemove(changed, ({ data: { action } }) => {
    // As it came: dispatch adds this screen as its source, and the root stack
    // then drops an action meant for itself.
    const leave = () => navigation.dispatch({ source: undefined, ...action });
    if (action.type !== 'GO_BACK' && action.type !== 'POP') return leave();
    Alert.alert('Go back?', 'What you changed on this page will be lost.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Go back', style: 'destructive', onPress: leave },
    ]);
  });
}

export default function GoalProposeScreen() {
  const { space } = useAppTheme();
  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();
  const { raw, goalId, skip, mentor, onboarding } = useLocalSearchParams<{ raw: string; goalId?: string; skip?: string; mentor?: string; onboarding?: string }>();
  const { proposal, loading, error, propose } = useGoalProposal();
  useEffect(() => { if (proposal && !proposal.safetyFlag) track('goal_draft_received'); }, [proposal]);

  const isSkip = skip === 'true';
  const [fields, setFields] = useState<Record<FieldKey, string>>({
    // Skipping the AI draft still keeps what was typed on step 1.
    // Too long for a title: the whole of it stays in the detail.
    title: isSkip ? skipTitle(raw ?? '') : '',
    description:
      isSkip && raw && [...raw].length > SKIP_TITLE_MAX ? raw.slice(0, DESCRIPTION_MAX) : '',
    costText: '',
    benefitText: '',
    failureText: '',
    deadline: '',
  });
  const [category, setCategory] = useState<Category>();
  // The first task repeats as this says. It opens on the draft's rhythm.
  const [repeat, setRepeat] = useState(() => toRepeat());
  const [stakeOn, setStakeOn] = useState(false);
  const [stake, setStake] = useState('');
  const [stakeRefused, setStakeRefused] = useState(0);

  // Step 1 keeps its text, but this page is made anew each time.
  const [edited, setEdited] = useState(false);
  const edit =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setEdited(true);
      setter(v);
    };
  useAskBeforeBack(edited);

  const set = (key: FieldKey) =>
    edit((v: string) => setFields((f) => ({ ...f, [key]: v })));

  useEffect(() => {
    if (!isSkip && raw) propose(raw);
  }, []);

  useEffect(() => {
    if (proposal?.safetyFlag) {
      // As the status compose screen does. Step 1 still has the text, and its
      // "fill it in myself" goes on without a draft.
      Alert.alert('You matter more than any goal', proposal.crisisResponse, [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
      return;
    }
    if (proposal) {
      // Only a day the field can show: "June 14, 2027" is a 400 at signing.
      const due = parseYmd((proposal.deadline ?? '').slice(0, 10));
      // maxLength only limits typing, not text set from here.
      setFields({
        title: (proposal.title ?? '').slice(0, TITLE_MAX),
        description: (proposal.description ?? '').slice(0, DESCRIPTION_MAX),
        costText: (proposal.costText ?? '').slice(0, TEXT_MAX),
        benefitText: (proposal.benefitText ?? '').slice(0, TEXT_MAX),
        failureText: (proposal.failureText ?? '').slice(0, TEXT_MAX),
        deadline: due ? toYmd(due) : '',
      });
      setCategory(optCategory(proposal.category));
      setRepeat(toRepeat(proposal.repeatRule));
      setEdited(false);
    }
  }, [proposal]);

  const canProceed = !!fields.title.trim();

  const handleNext = () => {
    if (stakeProblem(stakeOn, stake)) {
      setStakeRefused((n) => n + 1);
      return;
    }
    navigation.navigate(ROUTE_NAMES.GOAL.GOAL_PERSONALITY_SCREEN, {
      goalData: JSON.stringify({
        title: fields.title.trim(),
        description: fields.description.trim() || undefined,
        costText: fields.costText.trim() || undefined,
        benefitText: fields.benefitText.trim() || undefined,
        failureText: fields.failureText.trim() || undefined,
        deadline: fields.deadline.trim() || undefined,
        stakeAmount: stakeOf(stakeOn, stake) ?? undefined,
        category,
        repeatRule: repeat.frequency === 'none' ? undefined : repeatRule(repeat),
      }),
      ...(goalId ? { goalId } : {}),
      ...(mentor ? { mentor } : {}),
      ...(onboarding ? { onboarding } : {}),
    } as never);
  };

  return (
    <Screen scroll avoidKeyboard>
      <View style={styles.stepRow}>
        <StepDots total={3} active={1} />
        <Text variant="mono">{isSkip ? '2 / 3' : '2 / 3 · DRAFT'}</Text>
      </View>
      <Header
        title={loading ? 'Shaping it…' : isSkip || proposal?.safetyFlag ? 'Fill in your goal' : 'Here’s the shape of it.'}
        onBack={() => router.back()}
      />

      {!isSkip && error ? (
        <View style={{ marginBottom: space['4'], gap: space['2'] }}>
          <Text variant="muted" color="primary">
            {error}
          </Text>
          {/* The proposal ran once on mount with no way to ask again; a
              transient failure meant filling the form by hand. */}
          {raw ? (
            <Button label="Try again" variant="secondary" onPress={() => propose(raw)} />
          ) : null}
        </View>
      ) : null}

      {loading ? (
        <View style={{ gap: space['5'] }}>
          <FieldSkeleton />
          <FieldSkeleton />
          <FieldSkeleton />
          <FieldSkeleton />
        </View>
      ) : (
        <View style={{ gap: space['5'] }}>
          <EditableField
            label="THE GOAL"
            value={fields.title}
            onChange={set('title')}
            maxLength={TITLE_MAX}
            placeholder="Run 5k 3×/week by June 14"
            multiline={false}
          />
          <EditableField
            label="DETAIL"
            value={fields.description}
            onChange={set('description')}
            maxLength={DESCRIPTION_MAX}
            placeholder="Anything that makes it concrete"
          />
          <EditableField
            label={DEAL_LABELS.costText}
            value={fields.costText}
            onChange={set('costText')}
            maxLength={TEXT_MAX}
            placeholder="shoes · 90 min/wk · sore legs"
          />
          <EditableField
            label={DEAL_LABELS.benefitText}
            value={fields.benefitText}
            onChange={set('benefitText')}
            maxLength={TEXT_MAX}
            placeholder="energy back · wedding photos"
          />
          <EditableField
            label={DEAL_LABELS.failureText}
            value={fields.failureText}
            onChange={set('failureText')}
            maxLength={TEXT_MAX}
            placeholder="another summer of the same loop"
            accent
          />
          <DeadlineField value={fields.deadline} onChange={set('deadline')} />
          <RepeatField value={repeat} onChange={edit(setRepeat)} />
          <CategoryField value={category} onChange={edit(setCategory)} />

          <StakeField
            on={stakeOn}
            onToggle={edit(setStakeOn)}
            amount={stake}
            onChange={edit(setStake)}
            refused={stakeRefused}
          />

          {onboarding === 'true' ? <CheckInField /> : null}
        </View>
      )}

      <View style={{ marginTop: space['8'], paddingBottom: space['4'] }}>
        <Button label="Looks right →" onPress={handleNext} disabled={loading || !canProceed} />
        {loading || canProceed ? null : (
          <Text variant="muted" style={{ textAlign: 'center', marginTop: space['2'] }}>
            Give the goal a name first.
          </Text>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  pickerOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  pickerCard: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  },
  wheel: { alignSelf: 'center' },
  pickerActions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingTop: 8,
  },
});
