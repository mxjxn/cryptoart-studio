#!/usr/bin/env tsx
/**
 * Historical archive `eth_getLogs` backfill CLI.
 *
 * Scans marketplace contracts from their deploy block (or `--from-block`) to safe head
 * (or `--to-block`), populating full `chain_events`, `chain_indexer_bids`,
 * `chain_indexer_purchases`, exact `CANCELLED`/`FINALIZED` states, and `created_at`
 * timestamps. Synthetic `snapshot:` bids are automatically replaced as real bids land.
 *
 * Requires archive-capable RPC URLs in `CHAIN_8453_RPC_URL` / `CHAIN_1_RPC_URL`
 * (free PublicNode rejects historical archive `eth_getLogs`).
 *
 * Usage:
 *   CHAIN_8453_RPC_URL=https://... CHAIN_1_RPC_URL=https://... \
 *     pnpm --filter @cryptoart/chain-indexer backfill
 *
 *   pnpm --filter @cryptoart/chain-indexer backfill -- --chain 1 --chunk-size 10000
 *   pnpm --filter @cryptoart/chain-indexer backfill -- --chain 8453 --from-block 38886000 --chunk-size 10000
 */

import { config } from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { MARKETPLACE_CONTRACTS } from '../src/config/contracts';
import { backfillContract } from '../src/indexer/indexer';
import { getChainRpcUrl } from '../src/indexer/client';
import { resetDatabaseConnection } from '@cryptoart/db';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = resolve(__dirname, '../../..');

config({ path: resolve(projectRoot, '.env.local') });
config({ path: resolve(projectRoot, '.env') });
config({ path: resolve(projectRoot, 'apps/mvp/.env.local') });
config({ path: resolve(projectRoot, 'apps/mvp/.env') });

function parseArgs() {
  const args = process.argv.slice(2);
  let chainFilter: number | null = null;
  let fromBlock: bigint | undefined;
  let toBlock: bigint | undefined;
  let chunkSize = 5000;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--chain' && args[i + 1]) {
      chainFilter = parseInt(args[++i]!, 10);
    } else if (arg === '--from-block' && args[i + 1]) {
      fromBlock = BigInt(args[++i]!);
    } else if (arg === '--to-block' && args[i + 1]) {
      toBlock = BigInt(args[++i]!);
    } else if (arg === '--chunk-size' && args[i + 1]) {
      chunkSize = parseInt(args[++i]!, 10);
    }
  }

  return { chainFilter, fromBlock, toBlock, chunkSize };
}

async function main() {
  if (!process.env.STORAGE_POSTGRES_URL && !process.env.POSTGRES_URL) {
    console.error('❌ STORAGE_POSTGRES_URL or POSTGRES_URL environment variable is required');
    process.exit(1);
  }

  const { chainFilter, fromBlock, toBlock, chunkSize } = parseArgs();
  // Default to Ethereum first (1.4M blocks) then Base (24.6M blocks)
  const targetChains = chainFilter ? [chainFilter] : [1, 8453];
  const contracts = targetChains
    .map((cid) => MARKETPLACE_CONTRACTS.find((c) => c.chainId === cid))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  if (contracts.length === 0) {
    console.error(`❌ No marketplace contract config found for chains: ${targetChains.join(', ')}`);
    process.exit(1);
  }

  console.log(
    `\n📚 Starting historical archive backfill (chains=${targetChains.join(',')}, chunkSize=${chunkSize})...\n`
  );

  for (const contract of contracts) {
    const rpc = getChainRpcUrl(contract.chainId);
    console.log(`→ ${contract.label || contract.address} (chain ${contract.chainId})`);
    if (rpc?.includes('publicnode.com') && !rpc.includes('token') && !rpc.includes('key')) {
      console.warn(
        `  ⚠️  Using publicnode default RPC (${rpc}) — historical archive getLogs will likely be rejected. Set CHAIN_${contract.chainId}_RPC_URL to an archive RPC.`
      );
    }

    let chunksDone = 0;
    const result = await backfillContract(contract, {
      fromBlock: fromBlock ?? contract.startBlock,
      toBlock,
      maxBlockRange: chunkSize,
      onChunk: (info) => {
        chunksDone++;
        if (chunksDone % 25 === 0 || info.eventsCount > 0) {
          const pct =
            info.safeHead > contract.startBlock
              ? (
                  (Number(info.toBlock - contract.startBlock) /
                    Number(info.safeHead - contract.startBlock)) *
                  100
                ).toFixed(1)
              : '100.0';
          console.log(
            `  [chain ${info.chainId}] ${pct}% | block ${info.toBlock}/${info.safeHead} | chunk events=${info.eventsCount} (new=${info.eventsInserted})`
          );
        }
      },
    });

    if (result.errors?.length) {
      console.error(`  ❌ Errors on chain ${contract.chainId}:`, result.errors);
      resetDatabaseConnection();
      process.exit(1);
    }

    console.log(
      `  ✅ Chain ${contract.chainId} done: blocks ${result.startBlock}-${result.endBlock}, eventsInserted=${result.eventsIndexed} (${Math.round(result.timeTaken / 1000)}s)\n`
    );
  }

  console.log('✅ Historical backfill complete.\n');
  resetDatabaseConnection();
  process.exit(0);
}

main().catch((err) => {
  console.error('\n❌ Backfill failed:', err);
  resetDatabaseConnection();
  process.exit(1);
});
