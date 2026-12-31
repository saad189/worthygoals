import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { MotiView } from 'moti';
import { parseISO, startOfWeek } from 'date-fns';
import AnswerSheet, { AnswerSheetHandle } from '@/components/AnswerSheet';
import CrisisResources, { NotOkayLink } from '@/components/CrisisResources';
import { Button, MentorAvatar, Text } from '@/components/ui';
import { MAX_SCALE } from '@/components/ui/Text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { ExplainTaskPayload, ExplanationReason } from '@/models';
import { personaBySlug, PersonalitySlug } from '@/constants/Personalities';
import { triggerPersonalityHaptic, triggerSelectionHaptic } from '@/helpers/haptics';
import { ordinal } from '@/helpers/Ordinal';
import { pastDayLabel } from '@/helpers/DateUtil';

// Hi-Fi flow ④ · screen 10 (FAILURE → WHICH ONE?). Each note says only what the
// app actually does: a missed one-off returns tomorrow (tasks.service explain),
// a recurring one rolls forward, and the task can be edited from goal detail.
// Three verbs, three tones; "chose not to" is the honest one — it's accent-only (the same rust
// as the stake in goal creation) and the seriousness check (screen 11) follows it.
// `lateNote` is for when the next one isn't tomorrow's, or there is none: a day
// already over, a weekly or monthly task, or tomorrow's deleted.
const REASONS: {
  value: ExplanationReason;
  label: string;
  note: string;
  lateNote?: string;
  accent?: boolean;
}[] = [
  {
    value: 'couldnt',
    label: "Couldn't",
    note: "Body said no. It's back tomorrow — edit it smaller if you need to.",
    lateNote: 'Body said no. No shame in it.',
  },
  {
    value: 'forgot',
    label: 'Forgot',
    note: "It's on tomorrow's list. Light ribbing.",
    lateNote: 'It happens. Light ribbing.',
  },
  { value: 'chose_not_to', label: 'Chose not to', note: 'The honest one.', accent: true },
];

// In-voice line for the seriousness check, scaled to the matched mentor.
const SERIOUSNESS_LINE: Record<PersonalitySlug, string> = {
  lyra: "No judgment. But I won't keep nudging you toward something you've stopped wanting.",
  marcus:
    "No judgment. But I'm not going to keep buzzing your phone for something you don't want.",
  goggs: "I'M NOT WASTING MY BREATH ON A GOAL YOU DON'T WANT. SO — DO YOU?",
};

/** ExplainTaskDto.freeText's limit. */
const NOTE_MAX = 2000;

interface Props {
  taskTitle?: string;
  /** The day the task belongs to ("YYYY-MM-DD"), when it can be an earlier one. */
  taskDay?: string | null;
  /** It comes back some later day than tomorrow. */
  notTomorrow?: boolean;
  /** Its habit is over, so there is nothing to ask whether they want it. */
  ended?: boolean;
  /** The goal's cost and reward, as the user wrote them. */
  costText?: string | null;
  benefitText?: string | null;
  personalityId?: string | null;
  submitting: boolean;
  /** The server has this answer; until then nothing is asked about it. */
  recorded?: boolean;
  mentorReaction?: string | null;
  safetyFlag?: boolean;
  /** Misses already recorded this week for this goal (excluding this one).
   *  At 2+ prior misses this one is the 3rd — the seriousness check fires
   *  regardless of which reason was picked (design: "3RD MISS THIS WEEK"). */
  missCountThisWeek?: number;
  /** `asks`: the seriousness check follows this one, reaction or not. */
  onSubmit: (payload: ExplainTaskPayload, asks: boolean) => void;
  /** The seriousness check's three outs; each changes the goal itself. */
  onGoalAction?: (action: 'push' | 'pause' | 'let_go') => void;
  onClose: () => void;
}

export type ExplanationSheetHandle = AnswerSheetHandle;

const ExplanationSheet = forwardRef<ExplanationSheetHandle, Props>(
  (
    {
      taskTitle,
      taskDay,
      notTomorrow = false,
      ended = false,
      costText,
      benefitText,
      personalityId,
      submitting,
      recorded = false,
      mentorReaction,
      safetyFlag,
      missCountThisWeek = 0,
      onSubmit,
      onGoalAction,
      onClose,
    },
    ref,
  ) => {
    const { colors, space, radius, voice, fonts, fontSizes } = useAppTheme(personalityId ?? undefined);
    const sheetRef = useRef<AnswerSheetHandle>(null);
    const [reason, setReason] = useState<ExplanationReason | null>(null);
    const [note, setNote] = useState('');
    // What the seriousness check says, fixed when the answer is sent: once it is
    // recorded the refetched week counts it too, and the third miss would read
    // as the fourth. Null when there is nothing to ask.
    const [check, setCheck] = useState<{ missNumber: number; missTriggered: boolean } | null>(null);
    const [sent, setSent] = useState(false);
    /** They tapped "I'm not okay". */
    const [localCrisis, setLocalCrisis] = useState(false);

    const persona = personaBySlug(personalityId ?? undefined);
    const mentorName = persona?.name ?? 'Your mentor';
    const seriousLine = SERIOUSNESS_LINE[(persona?.slug ?? 'marcus') as PersonalitySlug];

    const showingCrisis = !!safetyFlag || localCrisis;
    // What they were writing is still there, and can be gone back to.
    const canGoBack = localCrisis && !sent && !safetyFlag;
    // Never before the server has read the words: a note about self-harm was met
    // with "Do you actually want this?".
    const showingSerious = recorded && !!check && !showingCrisis;
    const showingReaction =
      !submitting && !!mentorReaction && !showingCrisis && !showingSerious;

    React.useImperativeHandle(ref, () => ({
      open: () => {
        setReason(null);
        setNote('');
        setCheck(null);
        setSent(false);
        setLocalCrisis(false);
        sheetRef.current?.open();
      },
      close: (answered) => {
        if (answered && localCrisis) return;
        sheetRef.current?.close();
      },
    }));

    const view =
      showingReaction || showingCrisis ? 'result' : showingSerious ? 'serious' : 'pick';

    // Done with this answer. The next task's question is drawn just before open()
    // resets the rest, and with a reason still picked it scrolled to its end.
    useEffect(() => {
      if (view !== 'pick' && !canGoBack) setReason(null);
    }, [view, canGoBack]);

    const handleReasonSelect = (value: ExplanationReason) => {
      triggerSelectionHaptic();
      setReason(value);
    };

    // This miss's number within the week (prior recorded misses + this one).
    // From the 3rd on, every miss earns the check regardless of the reason —
    // the design's "3RD MISS THIS WEEK" trigger (screen 11).
    // A task from before this Monday is not a miss of this week.
    const beforeThisWeek =
      !!taskDay && parseISO(taskDay) < startOfWeek(new Date(), { weekStartsOn: 1 });
    const missNumber = beforeThisWeek ? 1 : missCountThisWeek + 1;
    const missTriggered = missNumber >= 3;

    const handleSubmit = () => {
      if (!reason) return;
      triggerPersonalityHaptic(personalityId);
      // The deliberate skip — or the 3rd miss this week, whatever the reason —
      // earns a seriousness check once it's recorded.
      const asks = !ended && (reason === 'chose_not_to' || missTriggered);
      setCheck(asks ? { missNumber, missTriggered } : null);
      setSent(true);
      onSubmit(
        {
          reason,
          freeText: note.trim() || undefined,
          personalityId: personalityId ?? undefined,
        },
        asks,
      );
    };

    // The three real outs on the seriousness check. The miss is already recorded.
    // "Push harder" raises the goal's push level (this mentor gets more direct
    // from the next answer on) and goes on to the reaction, if one came. Pause
    // takes the goal off today until it's resumed; Let it go retires it (it
    // stays in Goals, and can be brought back).
    const handleSeriousCommit = (action: 'push' | 'pause' | 'let_go') => {
      triggerPersonalityHaptic(personalityId);
      onGoalAction?.(action);
      if (action === 'push' && mentorReaction) setCheck(null);
      else onClose();
    };

    const pastDay = pastDayLabel(taskDay);
    const ownWords = [
      ['What it takes', costText],
      ['Why it matters', benefitText],
    ].filter(([, words]) => !!words?.trim());

    const s = StyleSheet.create({
      pick: { padding: space['5'], paddingBottom: space['6'] },
      taskEyebrow: { marginTop: space['1'], marginBottom: space['5'] },
      ownWords: { marginBottom: space['5'], gap: space['1'] },
      note: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
        backgroundColor: colors.canvas,
        color: colors.text,
        fontFamily: fonts.sans,
        fontSize: fontSizes.base,
        padding: space['3'],
        marginTop: space['2'],
        marginBottom: space['3'],
        minHeight: 72,
        // Longer text scrolls inside, so the button stays in view above the keyboard.
        maxHeight: 120,
        textAlignVertical: 'top',
      },
      option: {
        padding: space['4'],
        borderRadius: radius.md,
        borderWidth: 1.5,
        marginBottom: space['3'],
      },
      hint: { textAlign: 'center', marginTop: space['1'] },
      // ── Card (reaction · crisis · seriousness) ──
      card: {
        margin: space['5'],
        padding: space['4'],
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.canvas,
      },
      mentorRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: space['3'] },
      // Paragraph in the mentor's own type (`voice`), not the serif display headline.
      reactionText: { fontSize: 18, lineHeight: 27, marginBottom: space['4'] },
      resources: { marginBottom: space['4'] },
      seriousQ: { marginBottom: space['3'] },
      outStack: { gap: space['2'], marginTop: space['1'] },
    });

    const renderReactionView = () => (
      <MotiView
        from={{ opacity: 0, translateY: 16 }}
        animate={{ opacity: 1, translateY: 0 }}
        transition={{ type: 'timing', duration: 350 }}
        style={s.card}
      >
        {showingCrisis ? (
          <CrisisResources style={s.resources} />
        ) : (
          <>
            <View style={s.mentorRow}>
              <MentorAvatar mentor={personalityId ?? undefined} size={32} decorative />
              <Text variant="eyebrow">{mentorName}</Text>
            </View>
            <Text variant="body" style={[voice, s.reactionText]}>
              {mentorReaction}
            </Text>
          </>
        )}
        {canGoBack ? (
          <Button label="Back" onPress={() => setLocalCrisis(false)} />
        ) : (
          <Button label="Close" onPress={onClose} />
        )}
      </MotiView>
    );

    // Screen 11 — the seriousness check. Quiet, charged, three real outs.
    const renderSeriousView = () => (
      <MotiView
        from={{ opacity: 0, translateY: 16 }}
        animate={{ opacity: 1, translateY: 0 }}
        transition={{ type: 'timing', duration: 350 }}
        style={s.card}
      >
        <Text
          variant="eyebrow"
          color={check?.missTriggered ? 'primary' : undefined}
          style={{ marginBottom: space['2'] }}
        >
          {check?.missTriggered ? `${ordinal(check.missNumber)} MISS THIS WEEK` : 'A deliberate skip'}
        </Text>
        <Text variant="display" style={s.seriousQ}>
          Do you actually want this?
        </Text>
        <View style={s.mentorRow}>
          <MentorAvatar mentor={personalityId ?? undefined} size={32} decorative />
          <Text variant="eyebrow">{mentorName}</Text>
        </View>
        <Text variant="body" style={[voice, s.reactionText]}>
          {seriousLine}
        </Text>
        <View style={s.outStack}>
          <Button
            label="I want it. Push harder."
            onPress={() => handleSeriousCommit('push')}
          />
          <Button
            label="Let it go"
            variant="accent"
            onPress={() => handleSeriousCommit('let_go')}
          />
          <Button
            label="Pause this goal"
            variant="link"
            onPress={() => handleSeriousCommit('pause')}
          />
        </View>
      </MotiView>
    );

    return (
      <AnswerSheet
        ref={sheetRef}
        // Room for the button under the note once the keyboard is gone, so that it
        // is seen to be sending.
        height="92%"
        view={view}
        // The note is under the reasons. Only there: the reaction and the
        // resources are read from their top.
        keepEnd={!!reason && view === 'pick'}
        safetyFlag={safetyFlag}
        onClose={onClose}
      >
        {view === 'result' ? (
          renderReactionView()
        ) : view === 'serious' ? (
          renderSeriousView()
        ) : (
          <View style={s.pick}>
            <Text variant="display">Which one is it?</Text>
            <Text variant="eyebrow" style={s.taskEyebrow} numberOfLines={1}>
              {(taskTitle ?? 'Task').toUpperCase()} ·{' '}
              {pastDay ? `NOT ON ${pastDay.toUpperCase()}` : 'NOT TODAY'}
            </Text>

            {ownWords.length > 0 ? (
              <View style={s.ownWords}>
                {ownWords.map(([label, words]) => (
                  <Text key={label} variant="muted" numberOfLines={2}>
                    {label}: {words?.trim()}
                  </Text>
                ))}
              </View>
            ) : null}

            {REASONS.map(({ value, label, note: line, lateNote, accent }) => {
              const selected = reason === value;
              const ring = accent ? colors.primary : colors.text;
              const hint = pastDay || notTomorrow ? (lateNote ?? line) : line;
              return (
                <TouchableOpacity
                  key={value}
                  style={[
                    s.option,
                    {
                      borderColor: selected ? ring : colors.border,
                      backgroundColor: selected ? colors.canvas : colors.surface,
                    },
                  ]}
                  onPress={() => handleReasonSelect(value)}
                  accessibilityLabel={label}
                  accessibilityHint={hint}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                >
                  <Text variant="title" color={accent ? 'primary' : 'text'}>
                    {label}
                  </Text>
                  <Text variant="muted" style={{ marginTop: 2 }}>
                    {hint}
                  </Text>
                </TouchableOpacity>
              );
            })}

            {reason ? (
              <View>
                <Text variant="eyebrow">Tell me why · optional</Text>
                {/* gorhom's own input: the sheet rises above the keyboard only
                    for this one. Same growth limit as ui/TextInput. */}
                <BottomSheetTextInput
                  style={s.note}
                  accessibilityLabel="Tell me why, optional"
                  maxFontSizeMultiplier={MAX_SCALE.body}
                  value={note}
                  onChangeText={setNote}
                  editable={!submitting}
                  multiline
                  maxLength={NOTE_MAX}
                />
              </View>
            ) : null}

            <Button
              label="That's the truth"
              onPress={handleSubmit}
              loading={submitting}
              disabled={!reason || submitting}
              style={{ marginTop: space['2'] }}
            />
            {reason ? null : (
              <Text variant="muted" style={s.hint}>
                no shortcuts here · pick one
              </Text>
            )}
            <NotOkayLink onPress={() => setLocalCrisis(true)} />
          </View>
        )}
      </AnswerSheet>
    );
  },
);

ExplanationSheet.displayName = 'ExplanationSheet';
export default ExplanationSheet;
