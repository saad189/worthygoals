/**
 * How often a task comes back, and on which weekdays. Shared by "Add a task",
 * by "edit" on one, and by the goal wizard, which opens it on what the draft says.
 */
import React, { useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { parseISO } from 'date-fns';

import { Card, Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import type { TaskRepeatFrequency } from '@/models';

export type Repeat = {
  frequency: TaskRepeatFrequency;
  /** For weekly: ISO weekdays, 1 = Monday to 7 = Sunday, in order, never none. */
  days: number[];
};

const OPTIONS: ReadonlyArray<{ value: TaskRepeatFrequency; label: string }> = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const NO_DAY = 'Pick at least one day.';
/** The seven share one row: past this the two letters break on a 320 pt screen. */
const DAY_MAX_SCALE = 1.4;

const isoDay = (date: Date) => date.getDay() || 7;

/** What a draft's rule says; once, when there is none. `from` is "YYYY-MM-DD". */
export const toRepeat = (rule?: Record<string, unknown>, from?: string | null): Repeat => {
  const days = Array.isArray(rule?.days) ? (rule.days as number[]) : [];
  return {
    frequency: OPTIONS.find((o) => o.value === rule?.frequency)?.value ?? 'none',
    // A weekly without days is every seven days from then, or else from today.
    days: days.length ? days : [isoDay(from ? parseISO(from) : new Date())],
  };
};

/** What to send. All seven days are a daily, which is how the server keeps them. */
export const repeatRule = ({
  frequency,
  days,
}: Repeat): { frequency: TaskRepeatFrequency; days?: number[] } => {
  if (frequency !== 'weekly') return { frequency };
  return days.length === WEEKDAYS.length ? { frequency: 'daily' } : { frequency, days };
};

/** The day the first one is due: the server puts it on the same one. */
const startsOn = (repeat: Repeat): string => {
  const { days } = repeatRule(repeat);
  const today = isoDay(new Date());
  if (!days || days.includes(today)) return 'today';
  return WEEKDAYS[(days.find((d) => d > today) ?? days[0]) - 1];
};

export default function RepeatField({
  value,
  onChange,
  existing,
}: {
  value: Repeat;
  onChange: (r: Repeat) => void;
  /** A task that is there already: when it starts depends on its past days. */
  existing?: boolean;
}) {
  const { space } = useAppTheme();
  // The last day was tapped, which leaves it chosen.
  const [refused, setRefused] = useState(false);
  const toggle = (day: number) => {
    const days = value.days.includes(day)
      ? value.days.filter((d) => d !== day)
      : [...value.days, day].sort();
    setRefused(!days.length);
    if (days.length) onChange({ ...value, days });
    else AccessibilityInfo.announceForAccessibility(NO_DAY);
  };
  return (
    <View style={{ gap: space['2'] }}>
      <Text variant="eyebrow" color="textMuted">
        HOW OFTEN
      </Text>
      {/* Two by two: four in a row cut "Monthly" on a small phone. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space['2'] }}>
        {OPTIONS.map((o) => (
          <Card
            key={o.value}
            selected={o.value === value.frequency}
            onPress={() => {
              setRefused(false);
              onChange({ ...value, frequency: o.value });
            }}
            accessibilityLabel={o.label}
            style={{ flexGrow: 1, minWidth: '40%', alignItems: 'center', padding: space['3'] }}
          >
            <Text variant="label">{o.label}</Text>
          </Card>
        ))}
      </View>
      {value.frequency === 'weekly' ? (
        // Seven equal columns on every phone, so no padding beside the letters.
        <View style={{ flexDirection: 'row', gap: space['1'] }}>
          {WEEKDAYS.map((name, i) => (
            <Card
              key={name}
              selected={value.days.includes(i + 1)}
              onPress={() => toggle(i + 1)}
              accessibilityLabel={name}
              style={{
                flex: 1,
                minHeight: 44,
                alignItems: 'center',
                justifyContent: 'center',
                // The chosen border's width, which Card takes it from: with
                // none to take, a chosen day was wider than the others.
                padding: 1.5,
              }}
            >
              <Text variant="label" maxFontSizeMultiplier={DAY_MAX_SCALE}>
                {name.slice(0, 2)}
              </Text>
            </Card>
          ))}
        </View>
      ) : null}
      {refused ? (
        <Text variant="muted" color="dangerColor" role="alert">
          {NO_DAY}
        </Text>
      ) : null}
      <Text variant="muted">
        {existing
          ? `${value.frequency === 'none' ? 'Nothing comes after this one. ' : ''}Days you’ve already answered stay as they were.`
          : `Starts ${startsOn(value)}.`}
      </Text>
    </View>
  );
}
