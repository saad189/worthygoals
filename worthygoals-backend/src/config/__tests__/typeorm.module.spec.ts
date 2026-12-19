import { DataSource } from 'typeorm';
import { TypeOrmDatabaseModule } from '../typeorm.module';

// Its import validates process.env; nothing here needs config.
jest.mock('../config.module', () => ({ CustomConfigModule: class {} }));

const makeRunner = (failOn?: string) => {
  const calls: string[] = [];
  const record = (step: string) => () => {
    calls.push(step);
    return Promise.resolve();
  };
  const runner = {
    connect: jest.fn(record('connect')),
    startTransaction: jest.fn(record('BEGIN')),
    commitTransaction: jest.fn(record('COMMIT')),
    rollbackTransaction: jest.fn(record('ROLLBACK')),
    release: jest.fn(record('release')),
    query: jest.fn((sql: string) => {
      calls.push(sql);
      return failOn && sql.startsWith(failOn)
        ? Promise.reject(new Error('canceling statement due to lock timeout'))
        : Promise.resolve();
    }),
  };
  return { runner, calls };
};

const makeModule = (runner: object, runMigrations = jest.fn()) => {
  runMigrations.mockResolvedValue([]);
  const dataSource = {
    createQueryRunner: () => runner,
    runMigrations,
  } as unknown as DataSource;
  return new TypeOrmDatabaseModule(dataSource);
};

describe('TypeOrmDatabaseModule migration lock', () => {
  it('waits for the lock under its own timeouts, scoped to a transaction', async () => {
    const { runner, calls } = makeRunner();

    await makeModule(runner)['runMigrationsUnderLock']();

    expect(calls).toEqual([
      'connect',
      'BEGIN',
      'SET LOCAL statement_timeout = 0',
      "SET LOCAL lock_timeout = '10min'",
      'SELECT pg_advisory_lock($1)',
      'COMMIT',
      'SELECT pg_advisory_unlock($1)',
      'release',
    ]);
  });

  it('rolls back, releases and rethrows when the lock wait times out', async () => {
    const { runner, calls } = makeRunner('SELECT pg_advisory_lock');
    const runMigrations = jest.fn();

    await expect(
      makeModule(runner, runMigrations)['runMigrationsUnderLock'](),
    ).rejects.toThrow('lock timeout');

    expect(runMigrations).not.toHaveBeenCalled();
    expect(calls).toEqual(expect.arrayContaining(['ROLLBACK', 'release']));
    expect(calls).not.toContain('COMMIT');
  });
});
