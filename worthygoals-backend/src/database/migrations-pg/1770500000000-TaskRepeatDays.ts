import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The weekdays a weekly task falls on (ISO, 1 = Monday to 7 = Sunday).
 *
 * No backfill: existing weekly tasks stay on every seven days. The days saved
 * in goals."repeatRule" came from a prompt that never said how it numbers them.
 */
export class TaskRepeatDays1770500000000 implements MigrationInterface {
  name = 'TaskRepeatDays1770500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD "repeatDays" smallint array`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tasks" DROP COLUMN "repeatDays"`);
  }
}
