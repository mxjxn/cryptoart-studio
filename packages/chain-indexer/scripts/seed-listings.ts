#!/usr/bin/env tsx
/**
 * Fast on-chain snapshot seeder for marketplace listings.
 *
 * Uses multicall `getListing()` calls — works on free/non-archive RPCs and
 * populates all existing Base + Ethereum listings (plus current highest bids)
 * in a few seconds.
 *
 * By default, advances `indexed_contracts.last_indexed_block` to safe chain head
 * so the 1-minute Vercel cron starts tracking new events immediately without
 * attempting an archive getLogs scan from deploy block. Pass `--no-advance-checkpoint`
 * if you want to keep checkpoints unchanged.
 *
 * Usage:
 *   pnpm --filter @cryptoart/chain-indexer seed-listings
 *   pnpm --filter @cryptoart/chain-indexer seed-listings -- --chain 8453
 *   pnpm --filter @cryptoart/chain-indexer seed-listings -- --no-advance-checkpoint
 */

import { config } from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { MARKETPLACE_CONTRACTS } from '../src/config/contracts';
import { seedListingsFromContract } from '../src/indexer/snapshot-seeder';
import { resetDatabaseConnection } from '@cryptoart/db';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = resolve(__dirname, '../../..');

function loadEnvFiles() {
  config({ path: resolve(projectRoot, '.env.local') });
  config({ path: resolve(projectRoot, '.env') });
  config({ path: resolve(projectRoot, 'apps/mvp/.env.local') });
  config({ path: resolve(projectRoot, 'apps/mvp/.env') });
}

function parseArgs() {
  const args = process.argv.slice(2);
  let chainFilter: number | null = null;
  let advanceCheckpoint = true;
  let batchSize = 50;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--chain' && args[i + 1]) {
      chainFilter = parseInt(args[++i]!, 10);
    } else if (arg === '--no-advance-checkpoint') {
      advanceCheckpoint = false;
    } else if (arg === '--advance-checkpoint') {
      advanceCheckpoint = true;
    } else if (arg === '--batch-size' && args[i + 1]) {
      batchSize = parseInt(args[++i]!, 10);
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  return { chainFilter, advanceCheckpoint, batchSize, dryRun };
}

async function main() {
  const { chainFilter, advanceCheckpoint, batchSize, dryRun } = parseArgs();
  if (!dryRun) {
    loadEnvFiles();
  }

  if (!dryRun && !process.env.STORAGE_POSTGRES_URL && !process.env.POSTGRES_URL) {
    console.error('❌ STORAGE_POSTGRES_URL or POSTGRES_URL environment variable is required');
    process.exit(1);
  }

  const targetChains = chainFilter ? [chainFilter] : [8453, 1];
  const contracts = MARKETPLACE_CONTRACTS.filter((c) => targetChains.includes(c.chainId));

  if (contracts.length === 0) {
    console.error(`❌ No marketplace contract config found for chains: ${targetChains.join(', ')}`);
    process.exit(1);
  }

  console.log(
    `\n🌱 ${dryRun ? '[DRY RUN] ' : ''}Seeding marketplace listings snapshot (chains=${targetChains.join(',')}, advanceCheckpoint=${!dryRun && advanceCheckpoint})...\n`
  );

  for (const contract of contracts) {
    console.log(`→ ${contract.label || contract.address} (chain ${contract.chainId})`);
    const result = await seedListingsFromContract(contract, {
      batchSize,
      advanceCheckpoint,
      dryRun,
    });
    console.log(
      `  ✅ highestId=${result.highestListingId}, listings=${result.listingsUpserted} (ACTIVE=${result.statusCounts.ACTIVE}, FINALIZED=${result.statusCounts.FINALIZED}, CANCELLED=${result.statusCounts.CANCELLED}), snapshotBids=${result.snapshotBidsUpserted}, block=${result.snapshotBlock}, checkpointAdvanced=${result.checkpointAdvanced} (${result.timeTaken}ms)\n`
    );
  }

  console.log(dryRun ? '✅ Dry run complete (no DB writes).\n' : '✅ Snapshot seeding complete.\n');
  if (!dryRun) resetDatabaseConnection();
  process.exit(0);
}

main().catch((err) => {
  console.error('\n❌ Snapshot seeding failed:', err);
  resetDatabaseConnection();
  process.exit(1);
});
