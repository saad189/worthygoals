import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { DatabaseService } from '../database.service';

const SSL = { rejectUnauthorized: true };

jest.mock('pg', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: jest.fn(),
    query: jest.fn().mockResolvedValue({ rows: [{}] }),
    end: jest.fn(),
  })),
}));
jest.mock('../dataSource', () => ({
  __esModule: true,
  default: { options: { ssl: { rejectUnauthorized: true } } },
}));

describe('DatabaseService.ensureDatabase', () => {
  it('connects with the main data source TLS settings', async () => {
    const config = { get: jest.fn() } as unknown as ConfigService;

    await new DatabaseService(config).ensureDatabase();

    expect(Client).toHaveBeenCalledWith(
      expect.objectContaining({ database: 'postgres', ssl: SSL }),
    );
  });
});
