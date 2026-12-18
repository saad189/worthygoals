import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PRD §9.4 earned escalation: per-goal "push harder" level. Every existing
 * goal starts at 0, the supportive default.
 */
export class GoalPushLevel1770300000000 implements MigrationInterface {
  name = 'GoalPushLevel1770300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "goals" ADD "pushLevel" smallint NOT NULL DEFAULT '0'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "goals" DROP COLUMN "pushLevel"`);
  }
}
