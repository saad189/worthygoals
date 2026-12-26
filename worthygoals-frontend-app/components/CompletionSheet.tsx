import React, { forwardRef, useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { MotiView } from 'moti';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import AnswerSheet, { AnswerSheetHandle } from '@/components/AnswerSheet';
import { Button, Icon, MentorAvatar, Text } from '@/components/ui';
import { MAX_SCALE } from '@/components/ui/Text';
import { useAppTheme } from '@/hooks/useAppTheme';
import { CompleteTaskPayload } from '@/models';
import { uploadImage } from '@/services/media.service';
import { MOODS } from '@/constants/Moods';
import { personaBySlug } from '@/constants/Personalities';
import { triggerPersonalityHaptic, triggerSelectionHaptic } from '@/helpers/haptics';

// Hi-Fi screen 09 (SUCCESS → REFLECT): mood + memory pic + in-voice reaction.
const MAX_IMAGE_DIMENSION = 1024;

const CRISIS_RESOURCES =
  "Your wellbeing matters far more than any goal. " +
  "You don't have to be okay, and you're not alone.\n\n" +
  "If you're in crisis:\n" +
  "• Call or text 988 (Suicide & Crisis Lifeline)\n" +
  "• Text HOME to 741741 (Crisis Text Line)\n" +
  "• International: findahelpline.com";

interface Props {
  taskTitle?: string;
  personalityId?: string | null;
  submitting: boolean;
  mentorReaction?: string | null;
  safetyFlag?: boolean;
  /** Height covered at the bottom — the tab bar's, when shown on a tab. */
  bottomInset?: number;
  onSubmit: (payload: CompleteTaskPayload) => void;
  onClose: () => void;
}

export type CompletionSheetHandle = AnswerSheetHandle;

const CompletionSheet = forwardRef<CompletionSheetHandle, Props>(
  (
    { taskTitle, personalityId, submitting, mentorReaction, safetyFlag, bottomInset, onSubmit, onClose },
    ref,
  ) => {
    const { colors, space, radius, voice } = useAppTheme(personalityId ?? undefined);
    const sheetRef = useRef<AnswerSheetHandle>(null);
    const [mood, setMood] = useState<1 | 2 | 3 | 4 | null>(null);
    const [reflection, setReflection] = useState('');
    const [photoUri, setPhotoUri] = useState<string | null>(null);
    const [photoUploading, setPhotoUploading] = useState(false);
    const [mediaId, setMediaId] = useState<string | null>(null);
    const [localCrisis, setLocalCrisis] = useState(false);
    const [writing, setWriting] = useState(false);

    const persona = personaBySlug(personalityId ?? undefined);
    const mentorName = persona?.name ?? 'Your mentor';

    const showingReaction = !submitting && !!mentorReaction && !safetyFlag && !localCrisis;
    const showingCrisis = safetyFlag || localCrisis;
    const view = showingReaction || showingCrisis ? 'result' : 'form';

    React.useImperativeHandle(ref, () => ({
      open: () => {
        setMood(null);
        setReflection('');
        setPhotoUri(null);
        setMediaId(null);
        setLocalCrisis(false);
        setWriting(false);
        sheetRef.current?.open();
      },
      close: () => {
        setLocalCrisis(false);
        sheetRef.current?.close();
      },
    }));

    const pickAndUploadPhoto = useCallback(async () => {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission needed', 'Allow photo access to attach a memory picture.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.9,
      });

      if (result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      setPhotoUploading(true);
      try {
        const resized = await ImageManipulator.manipulateAsync(
          asset.uri,
          [{ resize: { width: Math.min(asset.width ?? MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION) } }],
          { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG },
        );

        const newMediaId = await uploadImage(
          resized.uri,
          `photo_${Date.now()}.jpg`,
          resized.width,
          resized.height,
        );
        setPhotoUri(resized.uri);
        setMediaId(newMediaId);
      } catch {
        Alert.alert('Upload failed', 'Could not attach photo. Try again.');
      } finally {
        setPhotoUploading(false);
      }
    }, []);

    const removePhoto = useCallback(() => {
      setPhotoUri(null);
      setMediaId(null);
    }, []);

    const handleSubmit = () => {
      if (!mood) return;
      triggerPersonalityHaptic(personalityId);
      onSubmit({
        moodScore: mood,
        reflection: reflection.trim() || undefined,
        memoryPictureId: mediaId ?? undefined,
        personalityId: personalityId ?? undefined,
      });
    };

    const handleMoodPress = (score: 1 | 2 | 3 | 4) => {
      triggerSelectionHaptic();
      setMood(score);
    };

    const s = StyleSheet.create({
      form: { padding: space['5'], paddingBottom: space['6'] },
      taskEyebrow: { marginTop: space['1'], marginBottom: space['5'] },
      sectionLabel: { marginBottom: space['3'] },
      moodRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginBottom: space['5'],
      },
      moodBtn: {
        flex: 1,
        alignItems: 'center',
        paddingVertical: space['3'],
        marginHorizontal: 4,
        borderRadius: radius.md,
        borderWidth: 1.5,
      },
      input: {
        borderWidth: 1,
        borderRadius: radius.md,
        padding: space['3'],
        minHeight: 72,
        // Longer text scrolls inside, so the button stays in view above the keyboard.
        maxHeight: 120,
        textAlignVertical: 'top',
        fontSize: 14,
        marginBottom: space['4'],
      },
      photoRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: space['5'],
        gap: 10,
      },
      photoThumb: { width: 56, height: 56, borderRadius: radius.sm },
      photoBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: space['3'],
        paddingHorizontal: space['4'],
        borderRadius: radius.md,
        borderWidth: 1,
        gap: 6,
      },
      removeBtn: { paddingVertical: space['2'], paddingHorizontal: space['2'] },
      notOkayBtn: { alignItems: 'center', paddingVertical: space['3'], marginTop: space['2'] },
      // ── In-voice reaction card ──
      reactionCard: {
        margin: space['5'],
        padding: space['4'],
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.canvas,
      },
      mentorRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: space['3'] },
      // The mentor reaction is a paragraph in the mentor's own type (`voice`):
      // sans for Marcus, serif italic for Lyra, mono caps for Goggs.
      reactionText: {
        fontSize: 18,
        lineHeight: 27,
        marginBottom: space['4'],
      },
      crisisText: { lineHeight: 22, marginBottom: space['4'] },
    });

    const renderReactionView = () => (
      <MotiView
        from={{ opacity: 0, translateY: 16 }}
        animate={{ opacity: 1, translateY: 0 }}
        transition={{ type: 'timing', duration: 350 }}
        style={s.reactionCard}
      >
        <View style={s.mentorRow}>
          <MentorAvatar mentor={personalityId ?? undefined} size={32} decorative={!showingCrisis} />
          <Text variant="eyebrow">{showingCrisis ? 'Resources' : mentorName}</Text>
        </View>
        <Text variant="body" style={showingCrisis ? s.crisisText : [voice, s.reactionText]}>
          {showingCrisis ? CRISIS_RESOURCES : mentorReaction}
        </Text>
        <Button label="Close" onPress={onClose} />
      </MotiView>
    );

    return (
      <AnswerSheet
        ref={sheetRef}
        height="78%"
        view={view}
        keepEnd={writing && view === 'form'}
        safetyFlag={safetyFlag}
        bottomInset={bottomInset}
        onClose={onClose}
      >
        {view === 'result' ? (
          renderReactionView()
        ) : (
          <View style={s.form}>
            <Text variant="display">Done.</Text>
            <Text variant="eyebrow" style={s.taskEyebrow} numberOfLines={1}>
              {(taskTitle ?? 'Task').toUpperCase()}
            </Text>

            <Text variant="eyebrow" style={s.sectionLabel}>
              How did it feel?
            </Text>
            <View style={s.moodRow}>
              {MOODS.map(({ score, icon, label }) => {
                const selected = mood === score;
                return (
                  <TouchableOpacity
                    key={score}
                    style={[
                      s.moodBtn,
                      {
                        borderColor: selected ? colors.text : colors.border,
                        backgroundColor: selected ? colors.canvas : colors.surface,
                      },
                    ]}
                    onPress={() => handleMoodPress(score)}
                    accessibilityLabel={`Mood: ${label}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Icon name={icon} size={26} color={selected ? 'text' : 'textMuted'} />
                    <Text
                      variant="label"
                      color={selected ? 'text' : 'textMuted'}
                      style={{ marginTop: 4, fontSize: 11 }}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text variant="eyebrow" style={s.sectionLabel}>
              Memory · optional
            </Text>
            <View style={s.photoRow}>
              {photoUri ? (
                <>
                  <Image source={{ uri: photoUri }} style={s.photoThumb} />
                  <TouchableOpacity style={s.removeBtn}
              onPress={removePhoto}
              accessibilityRole="button"
              accessibilityLabel="Remove photo">
                    <Text variant="label" color="primary">
                      Remove
                    </Text>
                  </TouchableOpacity>
                </>
              ) : (
                <TouchableOpacity
                  style={[s.photoBtn, { borderColor: colors.border, backgroundColor: colors.canvas }]}
                  onPress={pickAndUploadPhoto}
                  disabled={photoUploading}
                  accessibilityLabel="Attach a memory picture"
                  accessibilityRole="button"
                >
                  {photoUploading ? (
                    <ActivityIndicator size="small" color={colors.textMuted} />
                  ) : (
                    <Text variant="label" color="textMuted">
                      + Photo
                    </Text>
                  )}
                </TouchableOpacity>
              )}
            </View>

            {/* gorhom's own input: the sheet rises above the keyboard only for
                this one. Same growth limit as ui/TextInput. */}
            <BottomSheetTextInput
              style={[s.input, { borderColor: colors.border, color: colors.text, backgroundColor: colors.canvas }]}
              placeholder="Reflection (optional)"
              accessibilityLabel="Reflection, optional"
              placeholderTextColor={colors.textFaint}
              value={reflection}
              onChangeText={setReflection}
              onFocus={() => setWriting(true)}
              onBlur={() => setWriting(false)}
              maxFontSizeMultiplier={MAX_SCALE.body}
              multiline
              maxLength={500}
            />

            <Button
              label="Mark it done"
              onPress={handleSubmit}
              loading={submitting}
              disabled={!mood || submitting || photoUploading}
            />

            <TouchableOpacity
              style={s.notOkayBtn}
              onPress={() => setLocalCrisis(true)}
              accessibilityLabel="I'm not okay — get support resources"
              accessibilityRole="button"
            >
              <Text variant="muted" style={{ textDecorationLine: 'underline' }}>
                I'm not okay
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </AnswerSheet>
    );
  },
);

CompletionSheet.displayName = 'CompletionSheet';
export default CompletionSheet;
