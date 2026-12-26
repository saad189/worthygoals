/**
 * Worthy Goals — Weekly review (Hi-Fi flow ⑥, screen 15 · S43)
 * ─────────────────────────────────────────────────────────────
 * A per-goal accounting of the week: each goal's trend (this week vs last),
 * its delta, and the goal's own mentor reacting to it in voice. The danger
 * row (no completions this week) gets the rust accent — the one to talk about.
 * Reached from the dashboard's "THIS WEEK" header and, in the product, from the
 * in-voice Sunday push (screen 14 · already shipped as notification.weekly_review).
 */
import React from "react";
import { View, StyleSheet, RefreshControl, ViewStyle } from "react-native";
import { router } from "expo-router";
import Svg, { Path } from "react-native-svg";
import { Screen, Text, Card, Button, Header, MentorAvatar } from "@/components/ui";
import CrisisResources from "@/components/CrisisResources";
import { useAppTheme } from "@/hooks/useAppTheme";
import { usePull } from "@/hooks/usePull";
import { useWeeklyReview } from "@/hooks/useWeeklyReview";
import { ROUTE_NAMES } from "@/constants/Routes";
import type { GoalWeekRow, WeekTrend } from "@/models";

/**
 * "DEC 21 — 27", Monday to Sunday. weekStart is Monday's midnight in the zone
 * the server holds for the user. Read in the phone's zone, before the two agree
 * (useTimezoneSync), a week ending 23:59 spilled into an eighth day. So this
 * takes only which Monday it is, and counts the days from there.
 */
function formatRange(startIso: string): string {
  const monday = new Date(startIso);
  if (isNaN(monday.getTime())) return "";
  // Any zone's Monday midnight is within 14 hours of UTC's: step to midweek,
  // then back to that week's Monday. UTC from here on, as a plain calendar.
  monday.setUTCDate(monday.getUTCDate() + 3);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  const month = (d: Date) =>
    d.toLocaleDateString(undefined, { month: "short", timeZone: "UTC" }).toUpperCase();
  const sameMonth = monday.getUTCMonth() === sunday.getUTCMonth();
  return `${month(monday)} ${monday.getUTCDate()} — ${
    sameMonth ? "" : `${month(sunday)} `
  }${sunday.getUTCDate()}`;
}

const REASON_WORDS = {
  couldnt: "couldn't",
  forgot: "forgot",
  chose_not_to: "chose not to",
} as const;

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** "3 skips: forgot twice, chose not to once." The commonest first; null for none. */
function skipLine(counts: GoalWeekRow["skipReasons"]): string | null {
  const given = (Object.keys(REASON_WORDS) as (keyof typeof REASON_WORDS)[])
    .map((reason) => ({ words: REASON_WORDS[reason], n: counts?.[reason] ?? 0 }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n - a.n);
  const total = given.reduce((sum, { n }) => sum + n, 0);
  if (total === 0) return null;
  // A single skip needs no count: "1 skip: forgot."
  if (total === 1) return `1 skip: ${given[0].words}.`;
  return `${total} skips: ${given.map(({ words, n }) => `${words} ${times(n)}`).join(", ")}.`;
}

function TrendIcon({ trend, color }: { trend: WeekTrend; color: string }) {
  const path =
    trend === "up"
      ? "M2 10L6 6l3 3 3-5"
      : trend === "down"
        ? "M2 4l4 4 3-3 3 5"
        : "M2 7h10";
  return (
    <Svg width={14} height={14} viewBox="0 0 14 14">
      <Path
        d={path}
        stroke={color}
        strokeWidth={1.6}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** One goal's week. The commentary is in the mentor's own type (Marcus sans, Lyra
 *  serif, Goggs mono), not colour: as text, Lyra's blue and the rust are under
 *  4.5:1 on the card. */
function GoalReviewRow({ row }: { row: GoalWeekRow }) {
  const slug = row.mentorPersonalityId;
  const { colors, space, radius, voice } = useAppTheme(slug);

  const metaColor = row.danger ? colors.text : colors.textMuted;
  const trendColor = row.danger ? colors.textAccent : colors.text;

  const skips = skipLine(row.skipReasons);

  // Nothing done and not red: no day has been missed yet, so there is nothing to
  // set against last week. Monday morning read "-5" on a goal kept all week.
  const comparable = row.thisWeekCount > 0 || row.danger;
  const delta = comparable ? row.delta : 0;

  const cardStyle: ViewStyle = {
    ...styles.row,
    ...(row.danger
      ? { backgroundColor: colors.primarySubtle, borderColor: colors.primary, borderWidth: 1 }
      : {}),
  };

  return (
    <Card style={cardStyle}>
      <View style={styles.rowTop}>
        {row.safetyFlag ? null : <MentorAvatar mentor={slug} size={26} />}
        <Text
          variant="label"
          style={[styles.rowTitle, row.safetyFlag ? { marginLeft: 0 } : null]}
          numberOfLines={2}
        >
          {row.title}
        </Text>
        {/* No change is the flat icon alone: a dash beside it read "- -". */}
        {delta !== 0 ? (
          <Text variant="mono" style={{ color: metaColor, marginRight: space["2"] }}>
            {delta > 0 ? `+${delta}` : delta}
          </Text>
        ) : null}
        <TrendIcon trend={comparable ? row.trend : "flat"} color={trendColor} />
      </View>
      {skips ? (
        <Text variant="muted" color="text" style={{ marginTop: space["2"] }}>
          {skips}
        </Text>
      ) : null}
      {row.safetyFlag ? (
        <CrisisResources text={row.commentary} style={{ marginTop: space["2"] }} />
      ) : (
        <Text
          variant="body"
          color="text"
          style={[{ marginTop: space["2"] }, voice, { borderRadius: radius.xs }]}
        >
          {row.commentary}
        </Text>
      )}
    </Card>
  );
}

const ReviewScreen = () => {
  const { colors, space } = useAppTheme();
  const { review, loading, refetch, error } = useWeeklyReview();
  const { pulling, pull } = usePull(refetch);

  const goals = review?.goals ?? [];
  const eyebrow = review
    ? `WEEK ${review.weekNumber} · ${formatRange(review.weekStart)}`
    : "WEEKLY REVIEW";
  const sub = review
    ? `${review.onTrackCount} of ${review.totalGoals} on track`
    : "";

  return (
    <Screen
      scroll
      padded={false}
      refreshControl={
        <RefreshControl refreshing={pulling} onRefresh={pull} tintColor={colors.primary} />
      }
    >
      <View style={{ paddingHorizontal: space["5"] }}>
        {/* Header — eyebrow over the editorial "review." line, then the tally. */}
        <View style={styles.header}>
          <Header
            eyebrow={eyebrow}
            title="review."
            onBack={() => router.back()}
            style={{ marginBottom: 0 }}
          />
          {sub ? (
            <Text variant="muted" style={{ marginTop: space["1"] }}>
              {sub}
            </Text>
          ) : null}
          {error && review ? (
            <Text variant="muted" style={{ marginTop: space["1"] }}>
              Couldn't refresh your week. Pull down to try again.
            </Text>
          ) : null}
        </View>

        {loading && !review ? (
          <Card>
            <Text variant="muted">Pulling your week together…</Text>
          </Card>
        ) : error && !review ? (
          // retry:false on this query, so a timeout or 500 landed here as "No
          // goals yet" and read as if the user's goals were gone.
          <Card>
            <Text variant="muted">Couldn't load your week.</Text>
            <View style={{ marginTop: space["3"] }}>
              <Button label="Try again" onPress={refetch} />
            </View>
          </Card>
        ) : goals.length === 0 ? (
          <Card>
            <Text variant="muted">
              No goals yet. Set one to get your first weekly review.
            </Text>
          </Card>
        ) : (
          goals.map((row: GoalWeekRow) => (
            <GoalReviewRow key={row.goalId} row={row} />
          ))
        )}

        {goals.length > 0 ? (
          <View style={{ marginTop: space["4"] }}>
            <Button
              label="Set next week"
              onPress={() =>
                router.push(
                  `/${ROUTE_NAMES.GOAL.self}/${ROUTE_NAMES.GOAL.GOAL_CREATE_SCREEN}` as never
                )
              }
            />
            <Button
              label="Adjust goals"
              variant="link"
              onPress={() =>
                router.push(
                  `/${ROUTE_NAMES.TABS.self}/${ROUTE_NAMES.TABS.GOAL_LIST_SCREEN}` as never
                )
              }
            />
          </View>
        ) : null}

        <View style={{ height: space["20"] }} />
      </View>
    </Screen>
  );
};

export default ReviewScreen;

const styles = StyleSheet.create({
  header: { marginTop: 8, marginBottom: 20 },
  row: { marginBottom: 10 },
  rowTop: { flexDirection: "row", alignItems: "center" },
  rowTitle: { flex: 1, marginHorizontal: 10 },
});
