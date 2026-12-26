/**
 * The bottom sheet both answers to "Did you do it?" are given in: "Done." and
 * "Which one is it?". What they show is their own; how the sheet scrolls,
 * meets the keyboard and comes back for a crisis is the same.
 */
import React, {
  forwardRef,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetBackdropProps,
  BottomSheetScrollView,
  BottomSheetScrollViewMethods,
  ScrollEventsHandlersHookType,
  useScrollEventsHandlersDefault,
} from '@gorhom/bottom-sheet';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { useAppTheme } from '@/hooks/useAppTheme';

interface Props {
  /** How much it takes of the page between the clock and the tab bar, e.g. '78%'. */
  height: string;
  /** Which of its views is showing; each one starts at its top. */
  view: string;
  /** Keep the end in view: the user is writing there, just above the button. */
  keepEnd: boolean;
  /** The server read the user's words as a crisis. */
  safetyFlag?: boolean;
  onClose: () => void;
  children: ReactNode;
}

export interface AnswerSheetHandle {
  open: () => void;
  /** `answered`: only because the answer went through, so not from under the
   *  resources somebody asked for with "I'm not okay". */
  close: (answered?: boolean) => void;
}

type ScrollEvent = Parameters<
  NonNullable<ReturnType<ScrollEventsHandlersHookType>['handleOnScroll']>
>[0];

/** Runs `handler`, but not again from inside itself. */
export const once = (handler?: (event: ScrollEvent, context: never) => void) =>
  handler &&
  ((event: ScrollEvent, context: { running?: boolean }) => {
    'worklet';
    if (context.running) return;
    context.running = true;
    handler(event, context as never);
    context.running = false;
  });

// While the sheet is dragged, gorhom answers each scroll event by scrolling the
// content back to where it was. Once the keyboard is gone that place can be past
// the end; iOS then stops short of it and sends another scroll event from inside
// the call, which was answered the same way until the app ran out of stack.
const useScrollHandlers: ScrollEventsHandlersHookType = (ref, offsetY) => {
  const { handleOnScroll, handleOnBeginDrag, handleOnEndDrag, handleOnMomentumEnd } =
    useScrollEventsHandlersDefault(ref, offsetY);
  return useMemo(
    () => ({
      handleOnScroll: once(handleOnScroll),
      handleOnBeginDrag,
      handleOnEndDrag: once(handleOnEndDrag),
      handleOnMomentumEnd: once(handleOnMomentumEnd),
    }),
    [handleOnScroll, handleOnBeginDrag, handleOnEndDrag, handleOnMomentumEnd],
  );
};

const AnswerSheet = forwardRef<AnswerSheetHandle, Props>(
  ({ height, view, keepEnd, safetyFlag, onClose, children }, ref) => {
    const { colors } = useAppTheme();
    const sheetRef = useRef<BottomSheet>(null);
    const scrollRef = useRef<BottomSheetScrollViewMethods>(null);
    const [isOpen, setIsOpen] = useState(false);
    const snapPoints = useMemo(() => [height], [height]);

    React.useImperativeHandle(ref, () => ({
      open: () => {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        sheetRef.current?.expand();
      },
      close: () => sheetRef.current?.close(),
    }));

    // The sheet can be swiped away before the answer is back. When the user's
    // words read as a crisis the resources still have to be seen, so it comes
    // back up with them.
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
      // VoiceOver stays in an open sheet, and finds nothing of a closed one,
      // which is still drawn below the screen.
      <View
        style={StyleSheet.absoluteFill}
        pointerEvents="box-none"
        collapsable={false}
        accessibilityViewIsModal={isOpen}
        accessibilityElementsHidden={!isOpen}
        importantForAccessibility={isOpen ? 'auto' : 'no-hide-descendants'}
        onAccessibilityEscape={() => sheetRef.current?.close()}
      >
        <BottomSheet
          ref={sheetRef}
          index={-1}
          snapPoints={snapPoints}
          // v5 defaults enableDynamicSizing to true, which adds a content-height
          // detent and measures the content. This sheet sizes from its snap point
          // and its content is flex: 1 — keep the v4 behaviour.
          enableDynamicSizing={false}
          enablePanDownToClose
          // Stop below the clock, also when the keyboard pushes the sheet up. The
          // sheet has to be drawn outside <Screen>, which leaves that room too:
          // taken twice it made the sheet too short for its button.
          topInset={initialWindowMetrics?.insets.top ?? 0}
          // gorhom defaults the sheet to one accessible element ("Bottom Sheet"),
          // which hid every option from VoiceOver (and from the E2E flows).
          accessible={false}
          backdropComponent={renderBackdrop}
          // Closed only once it's down: one caught on its way, by the finger or
          // by the resources, comes back up without another onAnimate.
          onClose={() => {
            setIsOpen(false);
            onClose();
          }}
          // However it closes, the keyboard goes with it.
          onAnimate={(_from, to) => {
            if (to === -1) Keyboard.dismiss();
            else setIsOpen(true);
          }}
          keyboardBlurBehavior="restore"
          handleIndicatorStyle={{ backgroundColor: colors.border }}
          backgroundStyle={{ backgroundColor: colors.surface }}
        >
          {/* On a tab screen the page ends at the tab bar, and so does the sheet:
              nothing to pad. gorhom's scroll view, because its plain
              BottomSheetView takes the content's full height and a ScrollView
              inside that never scrolls. Keyed, so each view starts at its top. */}
          <BottomSheetScrollView
            key={view}
            ref={scrollRef}
            scrollEventsHandlersHook={useScrollHandlers}
            style={{ flex: 1, backgroundColor: colors.surface }}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={revealEnd}
            onLayout={revealEnd}
          >
            {children}
          </BottomSheetScrollView>
        </BottomSheet>
      </View>
    );
  },
);

AnswerSheet.displayName = 'AnswerSheet';
export default AnswerSheet;
