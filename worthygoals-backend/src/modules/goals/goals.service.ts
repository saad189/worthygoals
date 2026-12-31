import { parseLimit } from 'src/common/pagination';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Goal, Mentor, Task } from 'src/database/models';
import { AiGatewayService } from 'src/core/ai/gateway/ai-gateway.service';
import { SafetyService } from 'src/core/safety/safety.service';
import {
  GoalCategory,
  GoalStatus,
  TaskRepeatFrequency,
  TaskStatus,
} from 'src/common/constants';
import { UsersService } from '../users/users.service';
import {
  addMonthsClamped,
  dueOnDay,
  isoWeekday,
  localDay,
} from 'src/common/timezone';
import {
  deletedFrom,
  firstDueOn,
  lockChains,
  nextDueOn,
  nextOccurrence,
  removeOccurrences,
  rhythmOf,
} from '../tasks/task-chain';
import { CreateGoalDto } from './dto/create-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { ResponseGoalDto } from './dto/response-goal.dto';
import { ProposeGoalDto } from './dto/propose-goal.dto';
import { GoalProposalDto } from './dto/goal-proposal.dto';

// Prompt is date-aware: without today's date the model grounds relative
// timeframes ("by month end", "in 3 weeks") against its training era and emits
// dates in the past (e.g. 2023-10-31). `today` is passed in at call time.
//
// The same goes for weekdays: how they are numbered is said, and "twice a week"
// is worked out here, because the model can't count days reliably.
const WEEKDAYS =
  'Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday'.split(', ');

// In words: beside "6 = Saturday", "2 = [2,6]" was read as two days from 6.
const TIMES_A_WEEK = [
  'once',
  'twice',
  'three times',
  'four times',
  'five times',
  'six times',
];

/** `n` weekdays spread over the week, beginning with today's. */
const spreadDays = (today: string, n: number): string => {
  const first = isoWeekday(today) - 1;
  const days = Array.from(
    { length: n },
    (_, i) => ((first + Math.floor((i * 7) / n)) % 7) + 1,
  );
  return `[${days.sort().join(',')}]`;
};

/**
 * The last day of this month and of the eleven after it. On Dec 26 "by October"
 * came back as the October just gone, and was dropped as past.
 */
const monthEnds = (today: string): string =>
  Array.from({ length: 12 }, (_, i) =>
    addMonthsClamped(`${today.slice(0, 8)}31`, i),
  ).join(', ');

// ponytail: the common names only. A currency not listed here loses its sign in
// the draft and keeps its number; add its name when someone misses it. Letters
// bound a name, not \b: "10000usd" and "Rs5000" have none beside the digits.
const CURRENCY =
  /\p{Sc}|(?<!\p{L})(dollars?|bucks?|euros?|pounds?|quid|rupees?|rs|yen|usd|eur|gbp|inr|pkr)(?!\p{L})/iu;
// "$10,000", "US$ 10,000" and "10 000 €".
const ADDED_SIGN = /(?<!\p{L})\p{Lu}{0,2}\p{Sc}\s?(?=\d)|(?<=\d)\s?\p{Sc}/gu;

const buildProposalPrompt = (today: string) =>
  `You are a goal-structuring assistant. Today is ${WEEKDAYS[isoWeekday(today) - 1]}, ${today}. The user gives you a free-form ambition. Return a JSON object with exactly these fields — omit a field only if you genuinely cannot infer it:
- title: string (concise, action-oriented, ≤60 chars)
- description: string (one sentence expanding on the goal)
- costText: string (what the user will have to give up or endure)
- benefitText: string (the concrete reward when achieved)
- failureText: string (what is lost if they quit)
- deadline: ISO 8601 date string (YYYY-MM-DD), always in the future relative to today's date, if a timeframe is implied. A month or a day of the year means the next one still to come, next year's if this year's has passed. A month with no day means its last day, never its 1st: "by October" is the end of October. The coming months end on ${monthEnds(today)}. When they started, or how long they have been trying, is not a deadline: omit it
- repeatRule: how often they will do it, if regularity is implied: {"frequency":"daily"}, {"frequency":"weekly","days":[...]} or, only if they say it is monthly, {"frequency":"monthly"}. days are ISO weekdays: ${WEEKDAYS.map((d, i) => `${i + 1} = ${d}`).join(', ')}. If the user names the days, use exactly those. If the user gives only a number of times a week, or no number and you pick one, use exactly these days: ${TIMES_A_WEEK.map((t, i) => `${t} a week ${spreadDays(today, i + 1)}`).join('; ')}
- category: one of ${Object.values(GoalCategory).join(' | ')} (knowledge: reading, studying, learning a skill; spiritual: faith, prayer, meditation, gratitude; power: body, health, and anything that is neither of those, such as habits, money, work or people)

The app shows costText, benefitText and failureText as the user's own words. Write each the way they would jot it down themselves: one short phrase naming something they would see or feel day to day, such as "Quiet evenings", "A song at my brother's table" or "The guitar back under the bed". Never "you", a full sentence, or an abstraction like "missed opportunity" or "improved health".

Never add a currency or a unit the user did not write: "save five thousand" is "Save 5,000", not "Save $5,000", and "run six" is "Run six", not "Run 6 km".

Return ONLY valid JSON — no prose, no markdown fences.`;

/**
 * The outermost {...} of a reply. Claude tends to wrap JSON in ```json fences
 * despite the prompt, which JSON.parse rejects.
 */
export const extractJsonObject = (text: string): string =>
  text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1) || text;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

// Near-misses the model still emits (the old prompt asked for SPIRIT).
const CATEGORY_ALIASES = new Map<string, GoalCategory>([
  ['spirit', GoalCategory.SPIRITUAL],
  ['spirituality', GoalCategory.SPIRITUAL],
]);

/** Case/whitespace-insensitive match to GoalCategory; anything else → undefined. */
const toCategory = (v: unknown): GoalCategory | undefined => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return (Object.values(GoalCategory) as string[]).includes(s)
    ? (s as GoalCategory)
    : CATEGORY_ALIASES.get(s);
};

/**
 * Take only well-typed fields from the model's JSON. It was cast straight to
 * GoalProposalDto, so `{"title": 42}`, `{}` or `[]` came back as a "valid"
 * proposal; malformed JSON was handled, the wrong shape was not. Lengths match
 * CreateGoalDto, so an accepted proposal always passes validation on create.
 */
export function toProposal(
  raw: unknown,
  fallbackTitle: string,
): GoalProposalDto {
  const o =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const rule = (o.repeatRule ?? {}) as Record<string, unknown>;
  const { repeatFrequency, repeatDays } = rhythmOf(rule.frequency, rule.days);
  return {
    title: str(o.title, 255) ?? fallbackTitle,
    description: str(o.description, 2000),
    costText: str(o.costText, 1000),
    benefitText: str(o.benefitText, 1000),
    failureText: str(o.failureText, 1000),
    deadline: str(o.deadline, 40),
    category: toCategory(o.category),
    repeatRule:
      repeatFrequency === TaskRepeatFrequency.NONE
        ? undefined
        : {
            frequency: repeatFrequency,
            ...(repeatDays && { days: repeatDays }),
          },
  };
}

// The texts a user can empty on goal edit.
const CLEARABLE = [
  'description',
  'costText',
  'benefitText',
  'failureText',
] as const;

/** All that is signed, with what was left out empty, as on a new goal. */
const signedContent = (g: CreateGoalDto | Goal) =>
  ({
    title: g.title,
    description: g.description ?? null,
    category: g.category ?? GoalCategory.POWER,
    mentorId: g.mentorId ?? null,
    costText: g.costText ?? null,
    benefitText: g.benefitText ?? null,
    failureText: g.failureText ?? null,
    deadline: g.deadline ? new Date(g.deadline) : null,
    repeatRule: g.repeatRule ?? null,
    stakeAmount: g.stakeAmount ?? null,
    imageUri: g.imageUri ?? null,
    // A field added to the DTO and forgotten here would not compile.
  }) satisfies Record<keyof Omit<CreateGoalDto, 'id'>, unknown>;

@Injectable()
export class GoalsService {
  private readonly logger = new Logger(GoalsService.name);

  constructor(
    @InjectRepository(Goal)
    private readonly goalRepository: Repository<Goal>,
    @InjectRepository(Task)
    private readonly taskRepository: Repository<Task>,
    private readonly usersService: UsersService,
    private readonly gateway: AiGatewayService,
    private readonly safetyService: SafetyService,
  ) {}

  async propose(sub: string, dto: ProposeGoalDto): Promise<GoalProposalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');

    // Same gate as a status or an answer: the resources, never a drafted goal.
    // The gateway is not called, so it costs no quota and is recorded nowhere.
    if (this.safetyService.isCrisisSignal(dto.raw)) {
      return {
        ...toProposal({}, dto.raw.slice(0, 60)),
        safetyFlag: true,
        crisisResponse: this.safetyService.getCrisisResponse(),
      };
    }

    const today = localDay(user.timezone);
    const response = await this.gateway.chat({
      userId: user.id,
      feature: 'goal_propose',
      quality: 'high',
      maxTokens: 512,
      temperature: 0.4,
      messages: [
        { role: 'system', content: buildProposalPrompt(today) },
        { role: 'user', content: dto.raw },
      ],
    });

    // Told never to add a currency, the model still does about once in ten.
    const text = CURRENCY.test(dto.raw)
      ? response.text
      : response.text.replace(ADDED_SIGN, '');

    let raw: unknown;
    try {
      raw = JSON.parse(extractJsonObject(text));
    } catch {
      this.logger.warn(
        'Goal proposal JSON parse failed, returning minimal proposal',
      );
      raw = {};
    }
    const parsed = toProposal(raw, dto.raw.slice(0, 60));

    // Belt-and-braces: never hand back a malformed or past deadline even if the
    // model ignores the grounding instruction.
    if (
      parsed.deadline &&
      (isNaN(Date.parse(parsed.deadline)) || parsed.deadline < today)
    ) {
      parsed.deadline = undefined;
    }

    return parsed;
  }

  async create(sub: string, dto: CreateGoalDto): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    await this.assertMentorExists(dto.mentorId);
    // One transaction: a failed seed used to leave the goal saved behind a
    // 500, and the user's retry created it twice.
    const saved = await this.goalRepository.manager.transaction(async (em) => {
      const goal = em.create(Goal, { ...dto, userId: user.id });
      if (dto.id) return this.signOnce(goal, dto, user.timezone, em);
      await em.save(goal);
      await this.seedFirstTask(goal, user.timezone, em);
      return goal;
    });
    return this.toDto(saved);
  }

  /**
   * Signing with an id the app made: the same id again is the same goal. The
   * first try may have been saved behind a timeout, or still be running.
   *
   * ponytail: the last to arrive wins. A first try held up on its way until
   * after the second would put the older text back; number the tries if that
   * ever happens.
   */
  private async signOnce(
    signed: Goal,
    dto: CreateGoalDto,
    timezone: string,
    em: EntityManager,
  ): Promise<Goal> {
    // Never em.save() here: it updates the row that has this id, whoever's it
    // is. The insert waits for a first try still running, then does nothing.
    const { raw } = await em
      .createQueryBuilder()
      .insert()
      .into(Goal)
      // The type has no room for a jsonb object.
      .values(signed as QueryDeepPartialEntity<Goal>)
      .orIgnore()
      .returning('id')
      .execute();
    const isNew = (raw as unknown[]).length > 0;
    // Before the goal's own lock, as in update().
    if (!isNew) await lockChains(em);
    const goal = await em.findOne(Goal, {
      where: { id: dto.id, userId: signed.userId },
      // Not a full lock: "Not today" adds a task to the goal while it holds
      // the task read below, and each would wait for the other.
      lock: { mode: 'for_no_key_update' },
    });
    // Someone else's: says no more than that it was not saved.
    if (!goal) throw new ConflictException('This goal could not be saved');
    if (isNew) {
      await this.seedFirstTask(goal, timezone, em);
      return goal;
    }

    const content = signedContent(dto);
    const old = signedContent(goal);
    if (isDeepStrictEqual(old, content)) return goal;
    // They were told the first try failed, went back and changed it.
    await em.save(Object.assign(goal, content));
    const tasks = await em.find(Task, {
      where: { goalId: goal.id },
      order: { occurrenceIndex: 'DESC' },
      // As in resumeTasks: an answer may be landing.
      lock: { mode: 'pessimistic_write' },
    });
    // The hourly job may have added the next days. Not if they have answered
    // one, or written one themselves meanwhile: that one follows no other.
    const first = tasks.pop();
    const { frequency, days } = old.repeatRule ?? {};
    const rhythm = rhythmOf(frequency, days);
    if (!first) {
      // They deleted it: the new goal would have nothing to do.
      await this.seedFirstTask(goal, timezone, em);
    } else if (
      tasks.every((t) => t.parentTaskId) &&
      [first, ...tasks].every(
        (t) =>
          t.status === TaskStatus.PENDING &&
          t.title === old.title &&
          (t.description ?? null) === old.description &&
          t.repeatFrequency === rhythm.repeatFrequency &&
          isDeepStrictEqual(t.repeatDays ?? null, rhythm.repeatDays ?? null),
      )
    ) {
      first.deletedDays = deletedFrom(localDay(timezone), [first, ...tasks]);
      if (tasks.length) await removeOccurrences(em, tasks);
      await this.seedFirstTask(goal, timezone, em, first);
    }
    return goal;
  }

  /** An unknown id was a foreign-key 500. A goal may also have no mentor. */
  private async assertMentorExists(id?: number | null): Promise<void> {
    if (id == null) return;
    if (!(await this.goalRepository.manager.existsBy(Mentor, { id }))) {
      throw new NotFoundException('Mentor not found');
    }
  }

  // ponytail: seed ONE actionable task from the goal's AI-proposed repeatRule so
  // a new goal isn't empty (today screen + goal detail have something to do). The
  // recurring scheduler (materializeRecurringTasks) spins up every occurrence
  // after this first one is completed. Deliberately NOT a full task breakdown:
  // multi-step decomposition is left for a future second-AI pass that would
  // break a goal into a concrete task list.
  // See progress-report.html "Goal→task seeding" note for the upgrade path.
  private async seedFirstTask(
    goal: Goal,
    timezone: string,
    em: EntityManager,
    seeded?: Task,
  ): Promise<void> {
    // No recognisable cadence (the user left "how often" at once) still gets one
    // one-off task, so a new goal has something to do today.
    // NONE is excluded from roll-forward, so this stays a single task.
    const { frequency, days } = goal.repeatRule ?? {};
    const rhythm = {
      ...rhythmOf(frequency, days),
      deletedDays: seeded?.deletedDays ?? null,
    };

    const seed = {
      goalId: goal.id,
      title: goal.title,
      description: goal.description,
      ...rhythm,
      // Due on the user's today so it lands on the today screen, or on the
      // first weekday they chose.
      ...dueOnDay(firstDueOn(localDay(timezone), rhythm), timezone),
    };
    if (seeded) {
      // null, not undefined: an update leaves out what is undefined.
      const repeatDays = rhythm.repeatDays ?? null;
      await em.update(Task, { id: seeded.id }, { ...seed, repeatDays });
    } else {
      await em.save(em.create(Task, seed));
    }
  }

  async findAllForUser(
    sub: string,
    limit?: string,
  ): Promise<ResponseGoalDto[]> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goals = await this.goalRepository.find({
      where: { userId: user.id },
      order: { createdAt: 'DESC' },
      take: parseLimit(limit, { fallback: 100, max: 200 }),
    });
    return goals.map((g) => this.toDto(g));
  }

  async findOne(id: string, sub: string): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    return this.toDto(goal);
  }

  async update(
    id: string,
    sub: string,
    dto: UpdateGoalDto,
  ): Promise<ResponseGoalDto> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    await this.assertMentorExists(dto.mentorId);
    // Pause (paused) and Let it go (archived) need nothing beyond the status:
    // every surface that schedules or shows work reads active goals only.
    // Coming back does — see resumeTasks.
    const resuming =
      dto.status === GoalStatus.ACTIVE && goal.status !== GoalStatus.ACTIVE;
    // Easing off is the user's to do any time, all the way; more pressure comes
    // one "Push harder" at a time. The DTO caps it.
    if ((dto.pushLevel ?? 0) > goal.pushLevel + 1) {
      throw new BadRequestException(
        'pushLevel can only be raised one step at a time',
      );
    }
    const oldTitle = goal.title;
    // An emptied text is stored as if it had never been written.
    const cleared = Object.fromEntries(
      CLEARABLE.filter((k) => dto[k]?.trim() === '').map((k) => [k, null]),
    );
    this.goalRepository.merge(goal, {
      ...dto,
      ...cleared,
    } as unknown as Partial<Goal>);
    const renamed = goal.title !== oldTitle;
    const saved = await this.goalRepository.manager.transaction(async (em) => {
      if (resuming || renamed) await lockChains(em);
      const g = await em.save(goal);
      if (resuming) await this.resumeTasks(g, user.timezone, em);
      if (renamed) await this.renameTasks(g, oldTitle, user.timezone, em);
      return g;
    });
    return this.toDto(saved);
  }

  /**
   * A paused or let-go goal comes back with exactly one thing to do per habit,
   * today or on its next chosen weekday — not a pile of the days it sat out.
   *
   * While it was away nothing rolled forward, so its newest task is stranded
   * in the past. An unanswered one moves to that day; an answered one that
   * repeats gets its next occurrence there. The older unanswered ones go: they
   * were never answered, and they'd otherwise read as misses the user didn't
   * make. A habit whose newest task is today or later is left alone.
   */
  private async resumeTasks(
    goal: Goal,
    timezone: string,
    em: EntityManager,
  ): Promise<void> {
    const today = localDay(timezone);
    const tasks = await em.find(Task, {
      where: { goalId: goal.id },
      order: { occurrenceIndex: 'DESC', createdAt: 'DESC' },
      // An answer landing meanwhile (the app syncs offline ones as it opens)
      // would otherwise be undone by the save below, or deleted as unanswered.
      lock: { mode: 'pessimistic_write' },
    });
    const parents = new Set(tasks.map((t) => t.parentTaskId));
    const older: Task[] = [];
    for (const task of tasks) {
      if (!task.dueOn || task.dueOn >= today) continue;
      const pending = task.status === TaskStatus.PENDING;
      const dueOn = firstDueOn(today, task);
      if (parents.has(task.id)) {
        if (pending) older.push(task);
      } else if (pending) {
        await em.save(Object.assign(task, dueOnDay(dueOn, timezone)));
      } else if (task.repeatFrequency !== TaskRepeatFrequency.NONE) {
        await em.save(em.create(Task, nextOccurrence(task, dueOn, timezone)));
      }
    }
    if (older.length) await removeOccurrences(em, older);
  }

  /**
   * Tasks are seeded with the goal's title, so the ones still to do follow a
   * rename. A title the user gave a task, and tasks already answered, stay.
   *
   * Each occurrence copies its title from the one before, so a habit whose
   * newest task is answered would go on under the old name: its next one is
   * created here, renamed, instead of by the hourly job.
   */
  private async renameTasks(
    goal: Goal,
    oldTitle: string,
    timezone: string,
    em: EntityManager,
  ): Promise<void> {
    await em.update(
      Task,
      { goalId: goal.id, title: oldTitle, status: TaskStatus.PENDING },
      { title: goal.title },
    );
    const today = localDay(timezone);
    const tasks = await em.find(Task, { where: { goalId: goal.id } });
    const parents = new Set(tasks.map((t) => t.parentTaskId));
    for (const task of tasks) {
      // Still under the old title after the update above: answered.
      if (
        task.title !== oldTitle ||
        task.repeatFrequency === TaskRepeatFrequency.NONE ||
        parents.has(task.id)
      )
        continue;
      const dueOn = nextDueOn(task.dueOn ?? today, task, today);
      await em.save(
        em.create(Task, {
          ...nextOccurrence(task, dueOn, timezone),
          title: goal.title,
        }),
      );
    }
  }

  async remove(id: string, sub: string): Promise<void> {
    const user = await this.usersService.findByAccountSub(sub);
    if (!user) throw new NotFoundException('User not found');
    const goal = await this.goalRepository.findOne({ where: { id } });
    if (!goal) throw new NotFoundException(`Goal ${id} not found`);
    if (goal.userId !== user.id) throw new ForbiddenException();
    await this.goalRepository.remove(goal);
  }

  private toDto(goal: Goal): ResponseGoalDto {
    const {
      id,
      userId,
      mentorId,
      title,
      description,
      category,
      status,
      costText,
      benefitText,
      failureText,
      deadline,
      repeatRule,
      stakeAmount,
      pushLevel,
      imageUri,
      createdAt,
      updatedAt,
    } = goal;
    return {
      id,
      userId,
      mentorId,
      title,
      description,
      category,
      status,
      costText,
      benefitText,
      failureText,
      deadline,
      repeatRule,
      stakeAmount: stakeAmount ?? undefined,
      pushLevel,
      imageUri,
      createdAt,
      updatedAt,
    };
  }
}
