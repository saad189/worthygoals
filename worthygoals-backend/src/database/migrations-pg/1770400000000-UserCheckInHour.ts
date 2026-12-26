import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The hour of the evening push, in the user's own zone. Every existing user
 * keeps 20:00, the time it had for everyone.
 */
export class UserCheckInHour1770400000000 implements MigrationInterface {
  name = 'UserCheckInHour1770400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD "checkInHour" smallint NOT NULL DEFAULT '20'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "checkInHour"`);
  }
}
