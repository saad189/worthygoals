import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetScrollView,
  BottomSheetScrollViewMethods,
  BottomSheetTextInput,
  BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { MotiView } from 'moti';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { parseISO, startOfWeek } from 'date-fns';
import { Button, MentorAvatar, Text } from '@/components/ui';
import { MAX_SCALE } from '@/components/ui/Text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { ExplainTaskPayload, ExplanationReason } from '@/models';
import { personaBySlug, PersonalitySlug } from '@/constants/Personalities';
import { triggerPersonalityHaptic, triggerSelectionHaptic } from '@/helpers/haptics';
import { ordinal } from '@/helpers/Ordinal';
import { endOfPastDay } from '@/helpers/DateUtil';

// Hi-Fi flow ④ · screen 10 (FAILURE → WHICH ONE?). Each note says only what the
// app actually does: a missed one-off returns tomorrow (tasks.service explain),
// a recurring one rolls forward, and the task can be edited from goal detail.
// Three verbs, three tones; "chose not to" is the honest one — it's accent-only (the same rust
// as the stake in goal creation) and it triggers the seriousness check (screen 11).
// `lateNote` is for a day already over, whose next task isn't tomorrow's.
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
    lateNote: 'Body said no. Edit the next one smaller if you need to.',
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
  /** The goal's cost and reward, as the user wrote them. */
  costText?: string | null;
  benefitText?: string | null;
  personalityId?: string | null;
  submitting: boolean;
  mentorReaction?: string | null;
  safetyFlag?: boolean;
  /** Misses already recorded this week for this goal (excluding this one).
   *  At 2+ prior misses this one is the 3rd — the seriousness check fires
   *  regardless of which reason was picked (design: "3RD MISS THIS WEEK"). */
  missCountThisWeek?: number;
  /** Height covered at the bottom — the tab bar's, when shown on a tab. */
  bottomInset?: number;
  onSubmit: (payload: ExplainTaskPayload) => void;
  /** The seriousness check's two exits that change the goal itself. */
  onGoalAction?: (action: 'pause' | 'let_go') => void;
  onClose: () => void;
}

export interface ExplanationSheetHandle {
  open: () => void;
  close: () => void;
}

type Phase = 'pick' | 'serious';

const ExplanationSheet = forwardRef<ExplanationSheetHandle, Props>(
  (
    {
      taskTitle,
      taskDay,
      costText,
      benefitText,
      personalityId,
      submitting,
      mentorReaction,
      safetyFlag,
      missCountThisWeek = 0,
      bottomInset = 0,
      onSubmit,
      onGoalAction,
      onClose,
    },
    ref,
  ) => {
    const { colors, space, radius, voice, fonts, fontSizes } = useAppTheme(personalityId ?? undefined);
    const sheetRef = useRef<BottomSheet>(null);
    const scrollRef = useRef<BottomSheetScrollViewMethods>(null);
    const [reason, setReason] = useState<ExplanationReason | null>(null);
    const [note, setNote] = useState('');
    const [phase, setPhase] = useState<Phase>('pick');

    const snapPoints = useMemo(() => ['72%'], []);

    const persona = personaBySlug(personalityId ?? undefined);
    const mentorName = persona?.name ?? 'Your mentor';
    const seriousLine = SERIOUSNESS_LINE[(persona?.slug ?? 'marcus') as PersonalitySlug];

    const showingCrisis = !!safetyFlag;
    const showingReaction = !submitting && !!mentorReaction && !showingCrisis;
    const showingSerious = phase === 'serious' && !showingReaction && !showingCrisis;

    React.useImperativeHandle(ref, () => ({
      open: () => {
        setReason(null);
        setNote('');
        setPhase('pick');
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        sheetRef.current?.expand();
      },
      close: () => sheetRef.current?.close(),
    }));

    // Pause and Let it go close the sheet before the answer is back, and it
    // can be swiped away meanwhile. When the user's words read as a crisis the
    // resources still have to be seen, so the sheet comes back up with them.
    useEffect(() => {
      if (safetyFlag) sheetRef.current?.expand();
    }, [safetyFlag]);

    // The note is under the reasons, below the fold on a small phone and under
    // the keyboard once it's up: keep it and the button in view.
    const revealNote = () => {
      if (reason && phase === 'pick' && !showingReaction && !showingCrisis) {
        scrollRef.current?.scrollToEnd();
      }
    };

    const renderBackdrop = useCallback(
      (props: BottomSheetBackdropProps) => (
        <BottomSheetBackdrop {...props} disappearsOnIndex={-1} appearsOnIndex={0} />
      ),
      [],
    );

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

    const answer = (picked: ExplanationReason): ExplainTaskPayload => ({
      reason: picked,
      freeText: note.trim() || undefined,
      personalityId: personalityId ?? undefined,
    });

    const handleSubmit = () => {
      if (!reason) return;
      // The deliberate skip — or the 3rd miss this week, whatever the reason —
      // earns a seriousness check before it's recorded.
      if (reason === 'chose_not_to' || missTriggered) {
        triggerSelectionHaptic();
        setPhase('serious');
        return;
      }
      triggerPersonalityHaptic(personalityId);
      onSubmit(answer(reason));
    };

    // The three real outs on the seriousness check. All record the reason the
    // user actually picked; "push harder" also raises the goal's push level
    // (this mentor gets more direct from this reaction on) and keeps the sheet
    // for it. Pause takes the goal off today until it's resumed; Let it go
    // retires it (it stays in Goals, and can be brought back).
    const handleSeriousCommit = (action: 'push' | 'pause' | 'let_go') => {
      triggerPersonalityHaptic(personalityId);
      onSubmit({
        ...answer(reason ?? 'chose_not_to'),
        ...(action === 'push' && { pushHarder: true }),
      });
      if (action === 'push') return;
      onGoalAction?.(action);
      onClose();
    };

    const pastDay = !!endOfPastDay(taskDay);
    const ownWords = [
      ['What it takes', costText],
      ['Why it matters', benefitText],
    ].filter(([, words]) => !!words?.trim());

    const s = StyleSheet.create({
      content: { flex: 1, backgroundColor: colors.surface },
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
      // ── In-voice mentor card (reaction · crisis · seriousness) ──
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
      crisisText: { lineHeight: 22, marginBottom: space['4'] },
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
        <View style={s.mentorRow}>
          <MentorAvatar mentor={personalityId ?? undefined} size={32} decorative={!showingCrisis} />
          <Text variant="eyebrow">{showingCrisis ? 'Resources' : mentorName}</Text>
        </View>
        <Text variant="body" style={showingCrisis ? s.crisisText : [voice, s.reactionText]}>
          {showingCrisis
            ? "Your wellbeing matters far more than any goal.\n\nIf you're in crisis:\n• Call or text 988\n• Text HOME to 741741\n• findahelpline.com"
            : mentorReaction}
        </Text>
        <Button label="Close" onPress={onClose} />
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
          color={missTriggered ? 'primary' : undefined}
          style={{ marginBottom: space['2'] }}
        >
          {missTriggered ? `${ordinal(missNumber)} MISS THIS WEEK` : 'A deliberate skip'}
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
            loading={submitting}
            disabled={submitting}
          />
          <Button
            label="Let it go"
            variant="accent"
            onPress={() => handleSeriousCommit('let_go')}
            disabled={submitting}
          />
          <Button
            label="Pause this goal"
            variant="link"
            onPress={() => handleSeriousCommit('pause')}
            disabled={submitting}
          />
        </View>
      </MotiView>
    );

    return (
      <BottomSheet
        ref={sheetRef}
        index={-1}
        snapPoints={snapPoints}
        // v5 defaults enableDynamicSizing to true, which adds a content-height
        // detent and measures the content. This sheet sizes from its snap point
        // and its content is flex: 1 — keep the v4 behaviour.
        enableDynamicSizing={false}
        enablePanDownToClose
        // The keyboard can push the sheet to full height: stop below the clock.
        topInset={initialWindowMetrics?.insets.top ?? 0}
        // gorhom defaults the sheet to one accessible element ("Bottom Sheet"),
        // which hid every option from VoiceOver (and from the E2E flows).
        accessible={false}
        backdropComponent={renderBackdrop}
        onClose={onClose}
        // However it closes, the keyboard goes with it.
        onAnimate={(_from, to) => {
          if (to === -1) Keyboard.dismiss();
        }}
        keyboardBlurBehavior="restore"
        handleIndicatorStyle={{ backgroundColor: colors.border }}
        backgroundStyle={{ backgroundColor: colors.surface }}
      >
        {/* The sheet's container is the whole window, so on a tab screen its
            bottom strip sits under the tab bar: pad the content clear of it.
            gorhom's scroll view, because its plain BottomSheetView takes the
            content's full height and a ScrollView inside that never scrolls.
            Keyed, so each view starts at its top. */}
        <BottomSheetScrollView
          key={showingReaction || showingCrisis ? 'result' : showingSerious ? 'serious' : 'pick'}
          ref={scrollRef}
          style={s.content}
          contentContainerStyle={{ paddingBottom: bottomInset }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={revealNote}
          onLayout={revealNote}
        >
          {showingReaction || showingCrisis ? (
            renderReactionView()
          ) : showingSerious ? (
            renderSeriousView()
          ) : (
            <View style={s.pick}>
              <Text variant="display">Which one is it?</Text>
              <Text variant="eyebrow" style={s.taskEyebrow} numberOfLines={1}>
                {(taskTitle ?? 'Task').toUpperCase()} ·{' '}
                {pastDay && taskDay
                  ? `NOT ON ${parseISO(taskDay).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase()}`
                  : 'NOT TODAY'}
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
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text variant="title" color={accent ? 'primary' : 'text'}>
                      {label}
                    </Text>
                    <Text variant="muted" style={{ marginTop: 2 }}>
                      {pastDay ? (lateNote ?? line) : line}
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
            </View>
          )}
        </BottomSheetScrollView>
      </BottomSheet>
    );
  },
);

ExplanationSheet.displayName = 'ExplanationSheet';
export default ExplanationSheet;
