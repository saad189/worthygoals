/**
 * The bottom sheet both answers to "Did you do it?" are given in: "Done." and
 * "Which one is it?". What they show is their own; how the sheet scrolls, clears
 * the tab bar, meets the keyboard and comes back for a crisis is the same.
 */
import React, { forwardRef, ReactNode, useCallback, useEffect, useMemo, useRef } from 'react';
import { Keyboard } from 'react-native';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetBackdropProps,
  BottomSheetScrollView,
  BottomSheetScrollViewMethods,
} from '@gorhom/bottom-sheet';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { useAppTheme } from '@/hooks/useAppTheme';

interface Props {
  /** The part of the window it takes, e.g. '78%'. */
  height: string;
  /** Which of its views is showing; each one starts at its top. */
  view: string;
  /** Keep the end in view: the user is writing there, just above the button. */
  keepEnd: boolean;
  /** The server read the user's words as a crisis. */
  safetyFlag?: boolean;
  /** Height covered at the bottom — the tab bar's, when shown on a tab. */
  bottomInset?: number;
  onClose: () => void;
  children: ReactNode;
}

export interface AnswerSheetHandle {
  open: () => void;
  close: () => void;
}

const AnswerSheet = forwardRef<AnswerSheetHandle, Props>(
  ({ height, view, keepEnd, safetyFlag, bottomInset = 0, onClose, children }, ref) => {
    const { colors } = useAppTheme();
    const sheetRef = useRef<BottomSheet>(null);
    const scrollRef = useRef<BottomSheetScrollViewMethods>(null);
    const snapPoints = useMemo(() => [height], [height]);

    React.useImperativeHandle(ref, () => ({
      open: () => {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        sheetRef.current?.expand();
      },
      close: () => sheetRef.current?.close(),
    }));

    // The sheet can be closed before the answer is back: Pause and Let it go do
    // that, and it can be swiped away. When the user's words read as a crisis
    // the resources still have to be seen, so it comes back up with them.
    useEffect(() => {
      if (safetyFlag) sheetRef.current?.expand();
    }, [safetyFlag]);

    // The text field is below the fold on a small phone, and under the keyboard
    // once it's up.
    const revealEnd = () => {
      if (keepEnd) scrollRef.current?.scrollToEnd();
    };

    const renderBackdrop = useCallback(
      (props: BottomSheetBackdropProps) => (
        <BottomSheetBackdrop {...props} disappearsOnIndex={-1} appearsOnIndex={0} />
      ),
      [],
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
          key={view}
          ref={scrollRef}
          style={{ flex: 1, backgroundColor: colors.surface }}
          contentContainerStyle={{ paddingBottom: bottomInset }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={revealEnd}
          onLayout={revealEnd}
        >
          {children}
        </BottomSheetScrollView>
      </BottomSheet>
    );
  },
);

AnswerSheet.displayName = 'AnswerSheet';
export default AnswerSheet;
