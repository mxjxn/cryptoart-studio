import { NextResponse } from 'next/server';
import {
  indexAllContracts,
  getConfiguredContracts,
  resolveFactoryStartBlock,
  resolveMaxBlockRange,
  watchFactory,
  getDiscoveredCollections,
} from '@cryptoart/chain-indexer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Max 60s on Vercel Pro

/** Leave headroom for factory watches + response within the 60s limit */
const MARKETPLACE_BUDGET_MS = 45_000;
const FACTORY_BUDGET_MS = 55_000;

/**
 * GET /api/cron/index-events
 * Vercel Cron route for chain event indexing (runs every minute in apps/mvp).
 *
 * Authentication: Vercel automatically sends `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    console.error('[Cron/index-events] CRON_SECRET is not set');
    return NextResponse.json(
      { error: 'Server configuration error: CRON_SECRET not set' },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get('authorization');
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`;
  if (authHeader !== expectedAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const startTime = Date.now();
  const marketplaceDeadline = startTime + MARKETPLACE_BUDGET_MS;
  const factoryDeadline = startTime + FACTORY_BUDGET_MS;

  try {
    // Step 1: Index configured marketplace contracts in parallel so one chain never starves another
    const contracts = getConfiguredContracts();
    console.log(`[Cron/index-events] Indexing ${contracts.length} marketplace contract(s)...`);
    const results = await indexAllContracts(contracts, {
      maxBlockRange: resolveMaxBlockRange(),
      parallel: true,
      deadlineMs: marketplaceDeadline,
    });

    // Step 2: Watch factories if configured via env
    const supportedChains = [8453, 84532, 1];
    const discovered: string[] = [];
    const collectionsPerChain: Record<number, number> = {};

    for (const chainId of supportedChains) {
      if (Date.now() >= factoryDeadline) {
        console.warn('[Cron/index-events] Time budget reached before factory watches; stopping early');
        break;
      }

      const factoryAddress = process.env[`CHAIN_${chainId}_FACTORY_ADDRESS`];
      const factory1155Address = process.env[`CHAIN_${chainId}_ERC1155_FACTORY_ADDRESS`];
      const rpcUrl = process.env[`CHAIN_${chainId}_RPC_URL`];

      if (!rpcUrl || (!factoryAddress && !factory1155Address)) {
        continue;
      }

      const startBlock = resolveFactoryStartBlock(chainId);
      if (startBlock === null) {
        console.warn(
          `[Cron/index-events] Skipping factories on chain ${chainId}: set CHAIN_${chainId}_FACTORY_START_BLOCK to a positive deploy block`
        );
        continue;
      }

      if (factoryAddress) {
        try {
          const newCollections = await watchFactory(
            factoryAddress as `0x${string}`,
            chainId,
            [],
            startBlock
          );
          discovered.push(...newCollections);
        } catch (error) {
          console.error(`[Cron/index-events] Error watching ERC721 factory on chain ${chainId}:`, error);
        }
      }

      if (Date.now() >= factoryDeadline) {
        console.warn('[Cron/index-events] Time budget reached mid factory watches; stopping early');
        break;
      }

      if (factory1155Address) {
        try {
          const newCollections = await watchFactory(
            factory1155Address as `0x${string}`,
            chainId,
            [],
            startBlock
          );
          discovered.push(...newCollections);
        } catch (error) {
          console.error(`[Cron/index-events] Error watching ERC1155 factory on chain ${chainId}:`, error);
        }
      }

      const collections = await getDiscoveredCollections(chainId);
      collectionsPerChain[chainId] = collections.length;
    }

    const timeTaken = Date.now() - startTime;

    return NextResponse.json({
      success: true,
      timeTaken,
      results: results.map((r) => ({
        contract: r.contract,
        chainId: r.chainId,
        blocks: `${r.startBlock}-${r.endBlock}`,
        eventsIndexed: r.eventsIndexed,
        timeTaken: r.timeTaken,
        errors: r.errors,
      })),
      discovered,
      collectionsPerChain,
    });
  } catch (error) {
    console.error('[Cron/index-events] Indexing error:', error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Unknown error',
        timeTaken: Date.now() - startTime,
      },
      { status: 500 }
    );
  }
}
