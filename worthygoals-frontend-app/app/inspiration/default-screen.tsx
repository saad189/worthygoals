import React, { useCallback } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  ScrollView,
} from 'react-native';
import Skeleton from '@/components/Common/Skeleton';
import { Image } from 'expo-image';
import { FlashList } from '@shopify/flash-list';
import { useNavigation } from 'expo-router';
import { StackNavigationProp } from '@react-navigation/stack';
import { ParamListBase } from '@react-navigation/native';
import { Button, Header, Icon, Screen, Text } from '@/components/ui';
import { useAppTheme } from '@/hooks/useAppTheme';
import useBoard from '@/hooks/useBoard';
import { usePull } from '@/hooks/usePull';
import { BoardItem, MilestoneKind } from '@/models';
import { ROUTE_NAMES } from '@/constants';
import { moodFor } from '@/constants/Moods';
import { MotiView } from 'moti';

const MILESTONE_ICON = {
  streak_7: 'fire',
  streak_30: 'bolt',
  goal_completed: 'trophy',
} as const satisfies Record<MilestoneKind, string>;
const MILESTONE_LABEL: Record<MilestoneKind, string> = {
  streak_7: '7-day streak',
  streak_30: '30-day streak',
  goal_completed: 'Goal complete',
};

const MotivationalBoardScreen: React.FC = () => {
  const { colors, space, radius } = useAppTheme();
  const { items, loading, error, refresh } = useBoard();
  const { pulling, pull } = usePull(refresh);
  const navigation = useNavigation<StackNavigationProp<ParamListBase>>();

  const renderItem = useCallback(
    ({ item }: { item: BoardItem }) => {
      // E-5: discipline category colours retired — every win/milestone reads in
      // the single warm brand accent (rust), consistent with the Hi-Fi feed.
      const accent = colors.primary;

      if (item.type === 'milestone') {
        const kind = item.milestoneKind ?? 'streak_7';
        return (
          <MotiView
            from={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: 'timing', duration: 300 }}
            style={[
              styles.card,
              styles.milestoneCard,
              {
                backgroundColor: colors.surface,
                borderColor: accent,
                borderRadius: radius.md,
                margin: space['1'],
              },
            ]}
            accessibilityLabel={`${MILESTONE_LABEL[kind]} milestone for ${item.goalTitle}`}
          >
            <View style={styles.milestoneIcon}>
              <Icon name={MILESTONE_ICON[kind]} size={32} color="primary" />
            </View>
            <Text variant="eyebrow" color="primary" style={styles.milestoneLabel}>
              {MILESTONE_LABEL[kind]}
            </Text>
            {/* Half the page wide: any larger and a long word is split. */}
            <Text maxFontSizeMultiplier={1.5} style={[styles.milestoneGoal, { color: colors.text }]}>
              {item.goalTitle}
            </Text>
            {item.streakDays !== undefined && (
              <Text style={[styles.streakCount, { color: colors.textMuted }]}>
                {item.streakDays} days
              </Text>
            )}
          </MotiView>
        );
      }

      const hasPhoto = !!item.mediaUrl;
      const minHeight = hasPhoto ? 200 : 140;

      return (
        <MotiView
          from={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: 'timing', duration: 300 }}
        >
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() =>
              navigation.navigate(ROUTE_NAMES.TABS.INSPIRATION.IMAGE_VIEWER, {
                item,
              })
            }
            accessibilityLabel={`Win card: ${item.goalTitle ?? 'task'}, mood ${moodFor(item.moodScore).label}`}
            accessibilityRole="button"
            style={[
              styles.card,
              {
                minHeight,
                borderRadius: radius.md,
                margin: space['1'],
                overflow: 'hidden',
                justifyContent: 'flex-end',
              },
              // The surface is the page's own colour: the border makes it a card.
              !hasPhoto && {
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: colors.border,
              },
            ]}
          >
            {hasPhoto ? (
              <Image
                source={{ uri: item.mediaUrl }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                transition={200}
              />
            ) : null}
            <View
              style={[styles.cardOverlay, { backgroundColor: colors.overlayBlack }]}
            >
              <Icon name={moodFor(item.moodScore).icon} size={18} color="textWhite" />
              {item.goalTitle ? (
                <Text
                  variant="eyebrow"
                  // Not the accent: rust on this band is 1.1:1.
                  color="textWhite"
                  style={styles.goalName}
                >
                  {item.goalTitle}
                </Text>
              ) : null}
              {item.reflection ? (
                <Text
                  style={[styles.reflection, { color: colors.textWhite }]}
                  // Up to 2,000 characters: all of it is one tap away.
                  numberOfLines={4}
                >
                  {item.reflection}
                </Text>
              ) : null}
            </View>
          </TouchableOpacity>
        </MotiView>
      );
    },
    [colors, space, radius, navigation],
  );

  if (loading) {
    return (
      <Screen padded={false} edges={['top']} style={styles.container}>
        <View style={styles.titleContainer}>
          <Header title="board" eyebrow="your wins" onBack={() => navigation.goBack()} />
        </View>
        <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 12, paddingTop: 12 }}>
          <View style={{ flex: 1, gap: 12 }}>
            <Skeleton height={180} radius={12} />
            <Skeleton height={120} radius={12} />
          </View>
          <View style={{ flex: 1, gap: 12, paddingTop: 40 }}>
            <Skeleton height={120} radius={12} />
            <Skeleton height={160} radius={12} />
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen padded={false} edges={['top']} style={styles.container}>
      <View style={styles.titleContainer}>
        <Header title="board" eyebrow="your wins" onBack={() => navigation.goBack()} />
      </View>

      {/* An error with no items is its own state, with a way to retry —
          not the "nothing here yet" empty state underneath an error line. */}
      {error && items.length === 0 ? (
        <View style={styles.errorState}>
          <Text variant="muted" style={styles.errorText}>
            {error}
          </Text>
          <Button label="Try again" variant="secondary" onPress={refresh} />
        </View>
      ) : items.length === 0 && !loading ? (
        <ScrollView
          contentContainerStyle={styles.empty}
          refreshControl={<RefreshControl refreshing={pulling} onRefresh={pull} />}
        >
          <View style={styles.emptyIcon}>
            <Icon name="leaf" size={48} color="textMuted" />
          </View>
          <Text variant="display" style={styles.emptyTitle}>
            nothing here yet.
          </Text>
          <Text variant="muted" style={styles.emptyBody}>
            Finish tasks in a good mood and your wins start collecting here.
          </Text>
        </ScrollView>
      ) : (
        <FlashList
          masonry
          data={items}
          numColumns={2}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl refreshing={pulling} onRefresh={pull} />
          }
        />
      )}
    </Screen>
  );
};

export default MotivationalBoardScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  titleContainer: {
    marginBottom: 4,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  loader: {
    marginTop: 60,
  },
  listContent: {
    paddingBottom: 40,
    paddingHorizontal: 4,
  },
  card: {
    minHeight: 120,
  },
  cardOverlay: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
  },
  goalName: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  reflection: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 16,
  },
  milestoneCard: {
    borderWidth: 1.5,
    padding: 16,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 140,
  },
  milestoneIcon: {
    marginBottom: 6,
  },
  milestoneLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 4,
  },
  milestoneGoal: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
  streakCount: {
    fontSize: 11,
    marginTop: 4,
  },
  empty: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
  },
  emptyIcon: {
    marginBottom: 16,
  },
  emptyTitle: {
    marginBottom: 8,
    textAlign: 'center',
  },
  emptyBody: {
    textAlign: 'center',
  },
  errorText: {
    textAlign: 'center',
    marginTop: 20,
    paddingHorizontal: 20,
  },
  errorState: {
    gap: 16,
    paddingHorizontal: 20,
  },
});
