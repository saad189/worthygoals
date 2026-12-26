export const NOTIFICATION_QUEUE = 'notifications';

export type NotificationJobKind =
  | 'morning_setup'
  | 'evening_check_in'
  | 'task_due'
  | 'weekly_review'
  | 're_engage';

/**
 * The hours a person may pick for the evening push (users.checkInHour).
 * Evening only, because its copy is ("The day is ending"). 22 is the last: a
 * push may still go out 90 minutes after its hour, and from 23:00 that is
 * tomorrow, with tomorrow's tasks and tomorrow's cap.
 */
export const CHECK_IN_HOURS = { min: 17, max: 22 } as const;

export interface NotificationJobData {
  userId: number;
  kind: NotificationJobKind;
  scheduledFor: string; // ISO 8601 UTC instant of the scheduled delivery
  payload?: Record<string, unknown>;
}

/** A user's first session, in their own words — what the day-2 push quotes. */
export interface SessionOneRecap {
  goalTitle: string;
  benefit?: string;
  failure?: string;
  reflection?: string;
}

/** Job name for the delayed Expo receipt check that follows every send. */
export const PUSH_RECEIPTS_JOB = 'push_receipts';

export interface PushReceiptJobData {
  tickets: Array<{ id: string; token: string }>;
}

export type NotificationQueueData = NotificationJobData | PushReceiptJobData;
