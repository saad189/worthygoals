import {
  addDays,
  localDay,
  safeTimeZone,
  zonedMidnight,
} from 'src/common/timezone';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { format, addHours, subDays } from 'date-fns';
import { toZonedTime, fromZonedTime } from 'date-fns-tz';
import { NotificationLog } from 'src/database/models/notification-log.entity';
import { PushToken } from 'src/database/models/push-token.entity';
import { In, Not, Repository } from 'typeorm';
import { RegisterTokenDto } from './dto/register-token.dto';
import {
  NOTIFICATION_QUEUE,
  NotificationJobData,
  NotificationJobKind,
  NotificationQueueData,
  SessionOneRecap,
} from './types/notification-job.types';

/** Whether `firstAt` fell on the calendar day before `now`, in the user's zone. */
export function isSecondLocalDay(
  firstAt: Date,
  tz: string,
  now: Date,
): boolean {
  return localDay(tz, firstAt) === addDays(localDay(tz, now), -1);
}

const DAILY_CAP = 3;

/** The evening slot goes out as either of these. */
const EVENING_KINDS = ['evening_check_in', 'task_due'] as const;
type EveningKind = (typeof EVENING_KINDS)[number];
const isEvening = (kind: NotificationJobKind): kind is EveningKind =>
  EVENING_KINDS.includes(kind as EveningKind);

/** The user's local hour each push belongs to; the evening has their own. */
const SLOT_HOUR: Record<Exclude<NotificationJobKind, EveningKind>, number> = {
  morning_setup: 8,
  re_engage: 11,
  weekly_review: 18,
};
const slotHour = (kind: NotificationJobKind, checkInHour: number): number =>
  isEvening(kind) ? checkInHour : SLOT_HOUR[kind];

/** What decides when a user's pushes go out. */
export interface UserClock {
  timezone: string;
  checkInHour: number;
}
// How far from its hour a push may still go out: a little early for clock
// skew, late enough for queue delay and the job's retries.
const SLOT_EARLY_MIN = 5;
const SLOT_LATE_MIN = 90;
/** As Date.getDay() counts. */
const SUNDAY = 0;

// The evening slot goes out as `task_due` while today's tasks are still open
// (the processor decides at send time). Sunday adds the weekly review, which
// keeps the busiest day at DAILY_CAP.
const DAILY_SCHEDULE: Array<{
  kind: NotificationJobKind;
  /** Only on this local weekday. */
  weekday?: number;
}> = [
  { kind: 'morning_setup' },
  { kind: 'weekly_review', weekday: SUNDAY },
  { kind: 'evening_check_in' },
];

// Lapse re-engagement (PRD 9.4): after 3+ quiet days the next push must be
// in-character and shame-free. One push when the lapse is detected, then at
// most one a week — never a daily drumbeat at someone who left.
const LAPSE_DAYS = 3;
const LAPSE_RESEND_DAYS = 7;
const LAPSE_GIVE_UP_DAYS = 90;

// A goal made later than this after signing up is not from the first session.
const FIRST_SESSION_HOURS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_PAGE_SIZE = 500;

/**
 * One job per user, slot and instant. BullMQ ignores an id it already holds, so
 * the hourly cron adds each job once. The instant, not the local day: after a
 * flight the new zone's 08:00 is another job, while Paris to Berlin is the same
 * one. Not the zone's name either: BullMQ rejects an id with extra colons, and
 * one user on "+05:30" would fail the whole page.
 */
const slotJobId = (userId: number, kind: NotificationJobKind, at: Date) =>
  `${userId}:${kind}:${at.getTime()}`;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(PushToken)
    private readonly tokenRepo: Repository<PushToken>,
    @InjectRepository(NotificationLog)
    private readonly logRepo: Repository<NotificationLog>,
    @InjectQueue(NOTIFICATION_QUEUE)
    private readonly notifQueue: Queue<NotificationQueueData>,
  ) {}

  async registerToken(userId: number, dto: RegisterTokenDto): Promise<void> {
    // A device token belongs to whoever signed in last. Without this, user A's
    // row stayed active after user B signed in on the same phone, and A's
    // pushes landed on B's device.
    await this.tokenRepo.update(
      { token: dto.token, userId: Not(userId) },
      { active: false },
    );
    await this.tokenRepo.upsert(
      {
        userId,
        token: dto.token,
        platform: dto.platform ?? 'expo',
        timezone: dto.timezone ?? 'UTC',
        active: true,
      },
      ['userId', 'token'],
    );
    // users.timezone is the one zone every "today" uses; a registering device
    // is a fresh reading of it.
    if (dto.timezone) {
      await this.tokenRepo.manager.query(
        `UPDATE users SET timezone = $1 WHERE id = $2 AND timezone <> $1`,
        [dto.timezone, userId],
      );
    }
    this.scheduleSoon(userId);
  }

  /**
   * The user's work today, in their own day, on active goals only — what
   * decides whether a push has anything to say.
   */
  async todayWork(
    userId: number,
    tz: string,
  ): Promise<{ activeGoals: number; total: number; pending: number }> {
    const [row] = await this.tokenRepo.manager.query(
      `
      SELECT (SELECT count(*) FROM goals
               WHERE "userId" = $1 AND status = 'active')::int AS "activeGoals",
             count(t.id)::int AS total,
             (count(t.id) FILTER (WHERE t.status = 'pending'))::int AS pending
        FROM tasks t
        JOIN goals g ON g.id = t."goalId"
       WHERE g."userId" = $1 AND g.status = 'active' AND t."dueOn" = $2
      `,
      [userId, localDay(tz)],
    );
    return row;
  }

  /**
   * Whether now is this push's hour where the user is. A job is queued up to
   * 25 hours ahead for the zone they were in then; after a flight it fires at
   * some other hour, and the job queued for the new zone replaces it.
   *
   * The evening job must also be the one for the hour they have now. Moving
   * 20:00 to 19:00 leaves the old job queued, and at 20:00 it is still inside
   * the 19:00 window. So its own instant is compared, not only the clock.
   */
  isSlotTime(
    { kind, scheduledFor }: NotificationJobData,
    { timezone, checkInHour }: UserClock,
    now = new Date(),
  ): boolean {
    const minutesPast = (at: Date) => {
      const local = toZonedTime(at, timezone);
      return (
        local.getHours() * 60 +
        local.getMinutes() -
        slotHour(kind, checkInHour) * 60
      );
    };
    if (isEvening(kind)) {
      const slot = new Date(scheduledFor);
      if (minutesPast(slot) !== 0) return false;
      // Two pushes in one minute is one too many. The weekly review wins: it
      // comes once a week, so losing here would mean never. It goes out to
      // anyone with an active goal, which the evening push needs too, so
      // somebody always checks in.
      if (
        checkInHour === SLOT_HOUR.weekly_review &&
        toZonedTime(slot, timezone).getDay() === SUNDAY
      ) {
        return false;
      }
    }
    const late = minutesPast(now);
    return late >= -SLOT_EARLY_MIN && late <= SLOT_LATE_MIN;
  }

  /**
   * Whether "haven't heard from you" is still true and welcome. Asked at send
   * time: the job was queued up to a day ago. Someone who paused or let go of
   * every goal was promised no nudges; someone who never made one was not.
   */
  async shouldReEngage(userId: number, tz: string): Promise<boolean> {
    const [[activity], [goals]] = await Promise.all([
      this.lastActivity([userId]),
      this.tokenRepo.manager.query(
        `SELECT count(*)::int AS total,
                (count(*) FILTER (WHERE status = 'active'))::int AS active,
                max("updatedAt") AS "lastTs"
           FROM goals WHERE "userId" = $1`,
        [userId],
      ),
    ]);
    if (goals.total > 0 && goals.active === 0) return false;
    // Making or changing a goal is also coming back.
    const quietSince = Date.now() - LAPSE_DAYS * DAY_MS;
    const quiet = [activity?.lastTs, goals.lastTs].every(
      (ts) => !ts || new Date(ts).getTime() <= quietSince,
    );
    if (!quiet || !activity?.lastTs || !goals.total) return quiet;
    // Between Thursday's swim and Tuesday's nobody is late: only a day missed
    // since they were here is a lapse, or a one-off whose own day is over. With
    // nothing open at all, "Your commitments await your return" would not be
    // true.
    const [tasks] = await this.tokenRepo.manager.query(
      `
      SELECT bool_or(CASE WHEN t."repeatFrequency" = 'none'
                          THEN t."carriedOver" OR t."dueOn" < $2
                          ELSE t."dueOn" < $2 AND t."dueOn" > $3
                     END) AS missed
        FROM tasks t
        JOIN goals g ON g.id = t."goalId"
       WHERE g."userId" = $1 AND g.status = 'active' AND t.status = 'pending'
      `,
      [userId, localDay(tz), localDay(tz, new Date(activity.lastTs))],
    );
    return !!tasks.missed;
  }

  /**
   * The user's session one, if today is their second local day — null
   * otherwise. Session one is the oldest goal they still pursue, provided it
   * dates from when they signed up: a goal made weeks later, or one they have
   * since paused or let go of, is not "yesterday we started". Nor one with
   * nothing left to do: "The garage awaits", said of a garage cleared yesterday.
   */
  async sessionOneRecap(
    userId: number,
    tz: string,
    now = new Date(),
  ): Promise<SessionOneRecap | null> {
    const [goal]: Array<{
      id: string;
      title: string;
      benefitText: string | null;
      failureText: string | null;
      createdAt: Date;
    }> = await this.tokenRepo.manager.query(
      `SELECT g.id, g.title, g."benefitText", g."failureText", g."createdAt"
         FROM goals g
         JOIN users u ON u.id = g."userId"
        WHERE g."userId" = $1 AND g.status = 'active'
          AND g."createdAt" < u."dateAdded" + make_interval(hours => $2)
          AND EXISTS (SELECT 1 FROM tasks t
                       WHERE t."goalId" = g.id
                         AND CASE WHEN t."repeatFrequency" = 'none'
                                  THEN t.status = 'pending'
                                  -- An older day of a habit since set to once
                                  -- still repeats, but nothing follows from it.
                                  ELSE NOT EXISTS (
                                    SELECT 1 FROM tasks c
                                     WHERE c."parentTaskId" = t.id::text)
                                  OR (t.status = 'pending' AND t."dueOn" >= $3)
                             END)
        ORDER BY g."createdAt" LIMIT 1`,
      [userId, FIRST_SESSION_HOURS, localDay(tz, now)],
    );
    if (!goal || !isSecondLocalDay(new Date(goal.createdAt), tz, now)) {
      return null;
    }
    const [first]: Array<{ reflection: string }> =
      await this.tokenRepo.manager.query(
        `SELECT c.reflection FROM task_completions c
           JOIN tasks t ON t.id = c."taskId"
          WHERE t."goalId" = $1 AND c.reflection <> '' AND c."createdAt" < $2
          ORDER BY c."createdAt" LIMIT 1`,
        [goal.id, zonedMidnight(localDay(tz, now), tz)],
      );
    return {
      goalTitle: goal.title,
      benefit: goal.benefitText || undefined,
      failure: goal.failureText || undefined,
      reflection: first?.reflection || undefined,
    };
  }

  /** The user's zone and evening hour, as they are now, not when queued. */
  async userClock(userId: number): Promise<UserClock> {
    const [row] = await this.tokenRepo.manager.query(
      `SELECT timezone, "checkInHour" FROM users WHERE id = $1`,
      [userId],
    );
    return {
      timezone: safeTimeZone(row?.timezone),
      checkInHour: row?.checkInHour,
    };
  }

  async unregisterToken(userId: number, token: string): Promise<void> {
    await this.tokenRepo.update({ userId, token }, { active: false });
  }

  /**
   * Retire a token Expo reports as DeviceNotRegistered (app uninstalled or
   * the token rotated). Until receipts were read, the only path that ever set
   * active=false was the unregister route, so dead tokens were pushed to
   * forever.
   */
  async deactivateToken(token: string): Promise<void> {
    await this.tokenRepo.update({ token }, { active: false });
  }

  async getTokens(userId: number): Promise<PushToken[]> {
    return this.tokenRepo.find({ where: { userId, active: true } });
  }

  /**
   * Active tokens, one row per user, in keyset-paginated pages.
   *
   * The crons used to load every active token table-wide in one query and
   * then walk it with serial Redis round-trips per slot. Paging by userId keeps
   * memory flat as the user count grows. The zone is users.timezone — the
   * one the app keeps current — not a token's, which is only as fresh as the
   * device's last registration. `onlyUserId` gives that one user's page.
   */
  private async *activeUserPages(
    onlyUserId?: number,
  ): AsyncGenerator<Array<UserClock & { userId: number }>> {
    let afterUserId = -1;
    for (;;) {
      const page: Array<{
        userId: number;
        timezone: string | null;
        checkInHour: number;
      }> = await this.tokenRepo.manager.query(
        `
          SELECT DISTINCT ON (pt."userId")
                 pt."userId", u.timezone, u."checkInHour"
            FROM push_tokens pt
            JOIN users u ON u.id = pt."userId"
           WHERE pt.active = true AND pt."userId" > $1
             AND ($3::int IS NULL OR pt."userId" = $3)
           ORDER BY pt."userId"
           LIMIT $2
          `,
        [afterUserId, USER_PAGE_SIZE, onlyUserId ?? null],
      );
      if (!page.length) return;
      yield page.map((r) => ({
        userId: r.userId,
        timezone: safeTimeZone(r.timezone),
        checkInHour: r.checkInHour,
      }));
      if (page.length < USER_PAGE_SIZE) return;
      afterUserId = page[page.length - 1].userId;
    }
  }

  /**
   * Queue one user's next pushes now, for a change the hourly run would act on
   * too late: that run starts on the hour, when the push for that hour is
   * already behind it. A time moved to 19:00 at 18:40 would begin tomorrow.
   * Not awaited, so a slow queue never holds up saving the change.
   */
  scheduleSoon(userId: number): void {
    this.materializeNext24h(userId).catch((err) =>
      this.logger.error(`Failed to schedule user ${userId}: ${err.message}`),
    );
  }

  async materializeNext24h(onlyUserId?: number): Promise<void> {
    const nowUtc = new Date();

    for await (const users of this.activeUserPages(onlyUserId)) {
      const jobs = users.flatMap((user) =>
        this.dailyJobsForUser(user.userId, user, nowUtc),
      );
      if (!jobs.length) continue;
      try {
        // A jobId BullMQ already holds is ignored, which is what makes this
        // hourly cron idempotent — the per-slot getJob() round-trip it used to
        // make first was redundant.
        await this.notifQueue.addBulk(jobs);
      } catch (err) {
        this.logger.error(
          `Failed to schedule a page of ${users.length} users: ${err.message}`,
        );
      }
    }
  }

  private dailyJobsForUser(
    userId: number,
    { timezone: tz, checkInHour }: UserClock,
    nowUtc: Date,
  ) {
    const nowLocal = toZonedTime(nowUtc, tz);
    const windowEnd = addHours(nowLocal, 25);
    const jobs: Array<{
      name: NotificationJobKind;
      data: NotificationJobData;
      opts: { jobId: string; delay: number };
    }> = [];

    for (const slot of DAILY_SCHEDULE) {
      const candidate = new Date(nowLocal);
      candidate.setHours(slotHour(slot.kind, checkInHour), 0, 0, 0);

      if (candidate <= nowLocal) {
        candidate.setDate(candidate.getDate() + 1);
      }

      if (candidate > windowEnd) continue;
      // candidate holds the user's local wall-clock fields, so getDay() is
      // their weekday.
      if (slot.weekday !== undefined && candidate.getDay() !== slot.weekday) {
        continue;
      }

      // candidate holds local wall-clock fields; its own toISOString() is off by
      // the server-vs-user tz skew. fromZonedTime gives the true UTC instant.
      const scheduledUtc = fromZonedTime(candidate, tz);
      const delayMs = scheduledUtc.getTime() - Date.now();
      if (delayMs < 0) continue;

      jobs.push({
        name: slot.kind,
        data: {
          userId,
          kind: slot.kind,
          scheduledFor: scheduledUtc.toISOString(),
        },
        opts: {
          jobId: slotJobId(userId, slot.kind, scheduledUtc),
          delay: delayMs,
        },
      });
    }
    return jobs;
  }

  /**
   * Find users who went quiet — no completion, explanation, status post, or
   * chat message for LAPSE_DAYS+ — and enqueue one voiced `re_engage` push at
   * the next 11:00 in their timezone. Users who were never active
   * are skipped (that's an onboarding-funnel problem, not a lapse), and a
   * re_engage sent in the last LAPSE_RESEND_DAYS suppresses the next one.
   */
  async scheduleLapseReEngagement(): Promise<void> {
    for await (const users of this.activeUserPages()) {
      await this.scheduleLapseForPage(users);
    }
  }

  private async scheduleLapseForPage(
    users: Array<{ userId: number; timezone: string }>,
  ): Promise<void> {
    const tzByUser = new Map(users.map((u) => [u.userId, u.timezone]));
    const userIds = [...tzByUser.keys()];

    const rows = await this.lastActivity(userIds);

    const lapsed = rows.filter(
      (r) =>
        r.lastTs &&
        Date.now() - new Date(r.lastTs).getTime() >= LAPSE_DAYS * DAY_MS,
    );
    if (!lapsed.length) return;

    // Weekly cadence guard, one query for the page instead of a count per user.
    // The floor is taken in UTC; the one-day timezone slop is immaterial
    // against a seven-day window.
    const recentlyNudged: Array<{ userId: number }> =
      await this.logRepo.manager.query(
        `
        SELECT DISTINCT "userId" FROM notification_logs
         WHERE kind = 're_engage' AND "userId" = ANY($1) AND "sentDate" >= $2
        `,
        [
          lapsed.map((r) => r.userId),
          format(subDays(new Date(), LAPSE_RESEND_DAYS), 'yyyy-MM-dd'),
        ],
      );
    const suppressed = new Set(recentlyNudged.map((r) => r.userId));

    for (const row of lapsed) {
      if (suppressed.has(row.userId)) continue;

      const tz = safeTimeZone(tzByUser.get(row.userId));
      const daysSince = Math.floor(
        (Date.now() - new Date(row.lastTs as string).getTime()) / DAY_MS,
      );

      // Next 11:00 in the user's timezone. Same jobId dedupe as
      // the daily slots — BullMQ ignores a jobId it already holds.
      const nowLocal = toZonedTime(new Date(), tz);
      const candidate = new Date(nowLocal);
      candidate.setHours(SLOT_HOUR.re_engage, 0, 0, 0);
      if (candidate <= nowLocal) candidate.setDate(candidate.getDate() + 1);

      const scheduledUtc = fromZonedTime(candidate, tz);
      const delayMs = scheduledUtc.getTime() - Date.now();
      if (delayMs < 0) continue;

      await this.notifQueue.add(
        're_engage',
        {
          userId: row.userId,
          kind: 're_engage',
          scheduledFor: scheduledUtc.toISOString(),
          payload: { daysSince },
        },
        {
          jobId: slotJobId(row.userId, 're_engage', scheduledUtc),
          delay: delayMs,
        },
      );
    }
  }

  /**
   * Last activity per user across every surface that counts as "showing up".
   * Bounded to LAPSE_GIVE_UP_DAYS: this ran over all of history every tick,
   * and someone silent for that long has left — the PRD's rule is no drumbeat
   * at people who left.
   */
  private lastActivity(
    userIds: number[],
  ): Promise<Array<{ userId: number; lastTs: string | null }>> {
    return this.logRepo.manager.query(
      `
      SELECT a."userId" AS "userId", MAX(a.ts) AS "lastTs"
      FROM (
        SELECT m."userId" AS "userId", m."createdAt" AS ts
          FROM messages m
         WHERE m.role = 'user' AND m."userId" = ANY($1) AND m."createdAt" >= $2
        UNION ALL
        SELECT p."userId", p."createdAt" FROM status_posts p
         WHERE p."userId" = ANY($1) AND p."createdAt" >= $2
        UNION ALL
        SELECT g."userId", c."createdAt"
          FROM task_completions c
          JOIN tasks t ON t.id = c."taskId"
          JOIN goals g ON g.id = t."goalId"
         WHERE g."userId" = ANY($1) AND c."createdAt" >= $2
        UNION ALL
        SELECT g."userId", e."createdAt"
          FROM task_explanations e
          JOIN tasks t ON t.id = e."taskId"
          JOIN goals g ON g.id = t."goalId"
         WHERE g."userId" = ANY($1) AND e."createdAt" >= $2
      ) a
      GROUP BY a."userId"
      `,
      [userIds, subDays(new Date(), LAPSE_GIVE_UP_DAYS)],
    );
  }

  // The cap is notifications per day, not log rows: recordSent writes one row
  // per token, so counting rows let a user with three devices receive only the
  // morning push.
  async checkPacingAllowed(userId: number, tz: string): Promise<boolean> {
    const todayLocal = format(toZonedTime(new Date(), tz), 'yyyy-MM-dd');
    const row = await this.logRepo
      .createQueryBuilder('l')
      .select('COUNT(DISTINCT l.kind)', 'n')
      .where('l.userId = :userId', { userId })
      .andWhere('l.sentDate = :todayLocal', { todayLocal })
      .andWhere("l.status = 'sent'")
      .getRawOne<{ n: string }>();
    return Number(row?.n ?? 0) < DAILY_CAP;
  }

  /**
   * Tokens this slot already reached today, so a retried job doesn't re-push
   * them. The two evening kinds are one slot: a check-in moved from 20:00 to
   * 21:00 after the 20:00 push went out has a second job the same evening.
   */
  async tokensSentToday(
    userId: number,
    kind: NotificationJobKind,
    tz: string,
  ): Promise<Set<string>> {
    const sentDate = format(toZonedTime(new Date(), tz), 'yyyy-MM-dd');
    const rows = await this.logRepo.find({
      select: { token: true },
      where: {
        userId,
        kind: isEvening(kind) ? In(EVENING_KINDS) : kind,
        sentDate,
        status: 'sent',
      },
    });
    return new Set(rows.map((r) => r.token));
  }

  async recordSent(
    userId: number,
    kind: NotificationJobKind,
    tz: string,
    token: string,
    status = 'sent',
  ): Promise<void> {
    const sentDate = format(toZonedTime(new Date(), tz), 'yyyy-MM-dd');
    await this.logRepo.save({ userId, kind, sentDate, token, status });
  }
}
