import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The days of a habit still to come that the user deleted, so that nothing
 * brings one back.
 *
 * No backfill: one deleted before this only shows as a gap between two rows.
 */
export class TaskDeletedDays1770700000000 implements MigrationInterface {
  name = 'TaskDeletedDays1770700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tasks" ADD "deletedDays" text array`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tasks" DROP COLUMN "deletedDays"`);
  }
}
