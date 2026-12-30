import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Whether the hourly job moved an unanswered one-off to its present day.
 *
 * No backfill: one that is still open is marked the next night.
 */
export class TaskCarriedOver1770600000000 implements MigrationInterface {
  name = 'TaskCarriedOver1770600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD "carriedOver" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tasks" DROP COLUMN "carriedOver"`);
  }
}
