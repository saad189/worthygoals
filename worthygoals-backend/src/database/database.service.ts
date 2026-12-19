import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, ClientConfig } from 'pg';
import { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import dataSource from './dataSource';

@Injectable()
export class DatabaseService {
  private readonly logger = new Logger(DatabaseService.name);

  constructor(private readonly configService: ConfigService) {}

  public async ensureDatabase() {
    const host = this.configService.get<string>('DB_HOST');
    const port = this.configService.get<number>('DB_PORT');
    const user = this.configService.get<string>('DB_USERNAME');
    const password = this.configService.get<string>('DB_PASSWORD');
    const database = this.configService.get<string>('DB_NAME');

    const client = new Client({
      host,
      port,
      user,
      password,
      database: 'postgres',
      // The main data source's DB_SSL / DB_SSL_REJECT_UNAUTHORIZED handling,
      // reused: a managed Postgres that requires TLS refused this connection.
      // Only ever false or { rejectUnauthorized } — valid for both libraries'
      // TLS types, which differ in fields this never sets.
      ssl: (dataSource.options as PostgresConnectionOptions)
        .ssl as ClientConfig['ssl'],
    });
    try {
      await client.connect();
      const result = await client.query(
        `SELECT 1 FROM pg_database WHERE datname = $1`,
        [database],
      );
      if (result.rows.length === 0) {
        // Database name from env — strip non-identifier chars to prevent injection
        const safeName = (database ?? '').replace(/[^a-zA-Z0-9_]/g, '');
        await client.query(`CREATE DATABASE ${safeName}`);
        this.logger.log(`Database ${safeName} created.`);
      } else {
        this.logger.log(`Database ${database} already exists.`);
      }
    } catch (error: any) {
      this.logger.error(`Error ensuring database: ${error?.message}`);
    } finally {
      await client.end();
    }
  }
}
