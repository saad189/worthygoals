import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  OneToMany,
  JoinColumn,
} from 'typeorm';
import { ApiHideProperty } from '@nestjs/swagger';
import { TaskRepeatFrequency, TaskStatus } from 'src/common/constants';
import { Goal } from './goal.entity';
import { TaskCompletion } from './task-completion.entity';
import { TaskExplanation } from './task-explanation.entity';

@Entity('tasks')
@Index('idx_tasks_goal_id', ['goalId'])
@Index('idx_tasks_goal_status', ['goalId', 'status'])
@Index('idx_tasks_due_date', ['dueDate'])
@Index('idx_tasks_goal_due_created', ['goalId', 'dueDate', 'createdAt'])
@Index('idx_tasks_parent_occurrence', ['parentTaskId', 'occurrenceIndex'])
// Partial index for the recurring-task job; TypeORM compares partial-index
// predicates textually against Postgres's normalised form, so unsynchronised.
@Index('idx_tasks_recurring_due', { synchronize: false })
export class Task {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  goalId!: string;

  @Column({ length: 255 })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description?: string;

  @Column({ type: 'varchar', length: 16, default: TaskStatus.PENDING })
  status!: TaskStatus;

  @Column({ type: 'timestamptz', nullable: true })
  dueDate?: Date;

  /**
   * The user's calendar day this task belongs to ("YYYY-MM-DD"). "Today" is
   * `dueOn = localDay(user.timezone)`, so a timezone change can't push a task
   * onto a neighbouring day; `dueDate` stays as that day's local midnight for
   * display.
   */
  @Index('idx_tasks_due_on')
  @Column({ type: 'date', nullable: true })
  dueOn?: string;

  /** Whether `dueOn` is a later day than its own: a one-off left undone. */
  @ApiHideProperty()
  @Column({ type: 'boolean', default: false })
  carriedOver!: boolean;

  /**
   * The days of this habit still to come that the user deleted ("YYYY-MM-DD"),
   * kept on the row that follows the gap: nothing places a task on them again.
   * Text, as the driver turns a date[] into Dates.
   */
  @ApiHideProperty()
  @Column({ type: 'text', array: true, nullable: true })
  deletedDays?: string[] | null;

  @Column({ type: 'varchar', length: 16, default: TaskRepeatFrequency.NONE })
  repeatFrequency!: TaskRepeatFrequency;

  /**
   * The weekdays a weekly task falls on: ISO, 1 = Monday to 7 = Sunday. Null
   * is every seven days from the last one, and all a task from before had.
   */
  @Column({ type: 'smallint', array: true, nullable: true })
  repeatDays?: number[] | null;

  /** Populated for recurring instances: which occurrence # is this */
  @Column({ type: 'int', default: 0 })
  occurrenceIndex!: number;

  /** UUID of the parent recurring task (null for originals) */
  @Column({ type: 'varchar', length: 36, nullable: true })
  parentTaskId?: string;

  @ManyToOne(() => Goal, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'goalId', foreignKeyConstraintName: 'fk_tasks_goal' })
  goal!: Goal;

  @OneToMany(() => TaskCompletion, (c) => c.task)
  completions!: TaskCompletion[];

  @OneToMany(() => TaskExplanation, (e) => e.task)
  explanations!: TaskExplanation[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
