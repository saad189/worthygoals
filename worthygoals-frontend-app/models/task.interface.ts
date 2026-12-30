export type TaskStatus = 'pending' | 'completed' | 'skipped';
export type TaskRepeatFrequency = 'none' | 'daily' | 'weekly' | 'monthly';
export type ExplanationReason = 'couldnt' | 'forgot' | 'chose_not_to';

export interface TaskItem {
  id: string;
  goalId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  dueDate?: string;
  /** The user's calendar day this task belongs to ("YYYY-MM-DD"). */
  dueOn?: string | null;
  repeatFrequency: TaskRepeatFrequency;
  /** Weekly on these days, 1 = Monday to 7 = Sunday; null is every seven days. */
  repeatDays?: number[] | null;
  /** Days of this habit still to come that were deleted ("YYYY-MM-DD"). */
  deletedDays?: string[] | null;
  occurrenceIndex: number;
  parentTaskId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskPayload {
  title: string;
  goalId: string;
  description?: string;
  dueDate?: string;
  repeatFrequency?: TaskRepeatFrequency;
  repeatDays?: number[];
}

export interface CompleteTaskPayload {
  moodScore: 1 | 2 | 3 | 4;
  reflection?: string;
  memoryPictureId?: string;
  personalityId?: string;
  /** The day it counts for, when that isn't today (ISO). */
  answeredAt?: string;
}

export interface ExplainTaskPayload {
  reason: ExplanationReason;
  freeText?: string;
  personalityId?: string;
  /** The day it counts for, when that isn't today (ISO). */
  answeredAt?: string;
}

export interface TaskActionResponse<T> {
  data: T;
  mentorReaction?: string;
  safetyFlag?: boolean;
}

export interface TaskCompletion {
  id: string;
  taskId: string;
  moodScore: number;
  reflection?: string;
  memoryPictureId?: string;
  createdAt: string;
}

export interface TaskExplanation {
  id: string;
  taskId: string;
  reason: ExplanationReason;
  freeText?: string;
  createdAt: string;
}
