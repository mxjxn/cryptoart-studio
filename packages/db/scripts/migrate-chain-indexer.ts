#!/usr/bin/env tsx
/**
 * Targeted, production-safe migration runner for the chain indexer tables only
 * (0030_chain_events, 0031_marketplace_listings, 0032_marketplace_events).
 *
 * Unlike migrate-all, this never re-runs earlier migrations (such as 0003's
 * unguarded singleton INSERTs) against an existing production database.
 *
 * Usage: pnpm db:migrate-chain-indexer
 */

import { config } from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';
import { readFileSync, existsSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const projectRoot = resolve(__dirname, '../../..');
config({ path: resolve(projectRoot, '.env.local') });
config({ path: resolve(projectRoot, '.env') });
config({ path: resolve(__dirname, '../.env.local') });
config({ path: resolve(__dirname, '../.env') });

const connectionString = process.env.STORAGE_POSTGRES_URL || process.env.POSTGRES_URL;
if (!connectionString) {
  console.error('❌ STORAGE_POSTGRES_URL or POSTGRES_URL environment variable is required');
  process.exit(1);
}

const CHAIN_INDEXER_MIGRATIONS = [
  '0030_chain_events.sql',
  '0031_marketplace_listings.sql',
  '0032_marketplace_events.sql',
];

const url = new URL(connectionString);
console.log(`\n🔗 Connecting to database: ${url.hostname}${url.pathname}\n`);

async function run() {
  const sql = postgres(connectionString!);
  try {
    console.log('📦 Applying chain-indexer migrations (0030–0032)...\n');
    for (const file of CHAIN_INDEXER_MIGRATIONS) {
      const migrationPath = resolve(__dirname, '../migrations', file);
      if (!existsSync(migrationPath)) {
        throw new Error(`Migration file not found: ${migrationPath}`);
      }
      console.log(`→ Applying ${file}`);
      const content = readFileSync(migrationPath, 'utf-8').trim();
      await sql.unsafe(content);
      console.log(`  ✅ ${file} applied\n`);
    }
    console.log('✅ Chain-indexer migrations complete.\n');
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Chain-indexer migration failed:', error);
    process.exit(1);
  } finally {
    await sql.end();
  }
}

run();
