import 'dotenv/config';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Contract } from './contract.d.js';
import contractJson from './contract.json' with { type: 'json' };

export const contract = contractFromJson<Contract>(contractJson);

function timeoutFromEnv(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 100 && value <= 120_000 ? value : fallback;
}

const databaseUrl = process.env['DATABASE_URL']?.trim();
if (!databaseUrl) throw new Error('DATABASE_URL must be configured before the API can start.');

let parsedDatabaseUrl: URL;
try {
  parsedDatabaseUrl = new URL(databaseUrl);
} catch {
  throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
}
if (!['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol)) {
  throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
}

export const db = postgres({
  contract,
  url: databaseUrl,
  poolOptions: {
    connectionTimeoutMillis: timeoutFromEnv('DATABASE_CONNECTION_TIMEOUT_MS', 8_000),
    idleTimeoutMillis: timeoutFromEnv('DATABASE_IDLE_TIMEOUT_MS', 30_000),
  },
});
