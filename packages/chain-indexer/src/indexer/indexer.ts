import type { Address, Hex, Log } from 'viem';
import { parseAbiItem, decodeEventLog } from 'viem';
import { sql } from 'drizzle-orm';
import { getPublicClient, getSafeBlockNumber } from './client';
import { getCheckpoint } from './database';
import type { ContractConfig, ChainEvent, IndexingResult } from '../types/events';
import {
  processCreateListing,
  processCreateListingTokenDetails,
  processCreateListingFees,
  processBidEvent,
  processPurchaseEvent,
  processOfferEvent,
  processRescindOfferEvent,
  processAcceptOfferEvent,
  processModifyListing,
  processCancelListing,
  processFinalizeListing,
  processEscrowEvent,
} from './processors';

/**
 * Maximum block range to fetch in a single getLogs call.
 * Overridable via CHAIN_INDEXER_MAX_BLOCK_RANGE env var or per-call option.
 */
const DEFAULT_MAX_BLOCK_RANGE = 2000;

export function resolveMaxBlockRange(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const raw = process.env.CHAIN_INDEXER_MAX_BLOCK_RANGE?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = parseInt(raw, 10);
    if (parsed > 0) return parsed;
  }
  return DEFAULT_MAX_BLOCK_RANGE;
}

/**
 * Maximum number of retries for failed RPC calls
 */
const MAX_RETRIES = 3;

export interface IndexContractOptions {
  fromBlock?: bigint;
  toBlock?: bigint;
  maxBlockRange?: number;
  /** Stop before this wall-clock timestamp (ms since epoch) to leave budget for other work */
  deadlineMs?: number;
  /** If true, do not advance indexed_contracts checkpoint (useful for historical replays) */
  skipCheckpointUpdate?: boolean;
  /** Optional progress callback invoked after each chunk commits */
  onChunk?: (info: {
    chainId: number;
    fromBlock: bigint;
    toBlock: bigint;
    safeHead: bigint;
    eventsCount: number;
    eventsInserted: number;
  }) => void;
}

/**
 * Index events for a single contract
 * Fetches events in chunks and stores them with checkpoint updates
 */
export async function indexContract(
  config: ContractConfig,
  options?: IndexContractOptions
): Promise<IndexingResult> {
  const startTime = Date.now();
  const errors: string[] = [];

  try {
    if (config.startBlock <= 0n) {
      throw new Error(
        `Contract ${config.label || config.address} on chain ${config.chainId} requires a positive startBlock`
      );
    }

    const client = getPublicClient(config.chainId);

    // Get checkpoint (last indexed block)
    const checkpoint = await getCheckpoint(config.chainId, config.address);
    const fromBlock = options?.fromBlock ?? (checkpoint > 0n ? checkpoint + 1n : config.startBlock);

    // Get safe head block (staying behind chain head to avoid reorgs)
    const safeHead = await getSafeBlockNumber(config.chainId);
    const toBlock = options?.toBlock
      ? options.toBlock < safeHead
        ? options.toBlock
        : safeHead
      : safeHead;

    // If we're already caught up, return early
    if (fromBlock > toBlock) {
      return {
        contract: config.address,
        chainId: config.chainId,
        startBlock: fromBlock,
        endBlock: toBlock,
        eventsIndexed: 0,
        timeTaken: Date.now() - startTime,
      };
    }

    const maxRange = resolveMaxBlockRange(options?.maxBlockRange);
    let currentBlock = fromBlock;
    let totalEventsIndexed = 0;
    let lastCompletedBlock = fromBlock > 0n ? fromBlock - 1n : 0n;

    // Process in chunks
    while (currentBlock <= toBlock) {
      if (options?.deadlineMs !== undefined && Date.now() >= options.deadlineMs) {
        console.warn(
          `[Indexer] Time budget reached for ${config.label || config.address}; stopping at block ${lastCompletedBlock}`
        );
        break;
      }

      const chunkEnd = currentBlock + BigInt(maxRange) - 1n;
      const endBlock = chunkEnd < toBlock ? chunkEnd : toBlock;

      try {
        // Fetch logs for this chunk
        const logs = await fetchLogsWithRetry(
          client,
          config,
          currentBlock,
          endBlock
        );

        // Parse events
        const events = logs.map((log) => parseLogToEvent(config, log));

        // Fetch block timestamps for events (required — do not fall back to wall clock)
        const blockTimestamps = new Map<bigint, bigint>();
        for (const event of events) {
          if (!blockTimestamps.has(event.blockNumber)) {
            const block = await client.getBlock({ blockNumber: event.blockNumber });
            blockTimestamps.set(event.blockNumber, block.timestamp);
          }
        }

        // Resolve tx.from for CreateListing events (MarketplaceLib's CreateListing event
        // does not emit seller; matches subgraph's `event.transaction.from`)
        const txSenders = new Map<string, Address>();
        for (const event of events) {
          if (event.eventName !== 'CreateListing') continue;
          if (typeof event.args.seller === 'string' && event.args.seller.startsWith('0x')) {
            continue;
          }
          const txKey = event.transactionHash.toLowerCase();
          if (!txSenders.has(txKey)) {
            const tx = await client.getTransaction({ hash: event.transactionHash });
            txSenders.set(txKey, tx.from);
          }
        }

        // Process events into domain tables and store with checkpoint in single transaction
        const result = await processAndStoreEvents(
          config.chainId,
          config.address,
          events,
          endBlock,
          blockTimestamps,
          txSenders,
          options?.skipCheckpointUpdate ?? false
        );

        totalEventsIndexed += result.eventsInserted;
        lastCompletedBlock = endBlock;

        options?.onChunk?.({
          chainId: config.chainId,
          fromBlock: currentBlock,
          toBlock: endBlock,
          safeHead,
          eventsCount: events.length,
          eventsInserted: result.eventsInserted,
        });

        console.log(
          `[Indexer] ${config.label || config.address} | Blocks ${currentBlock}-${endBlock} | ${events.length} events | ${result.eventsInserted} new`
        );
      } catch (error) {
        const errorMsg = `Failed to index blocks ${currentBlock}-${endBlock}: ${error instanceof Error ? error.message : String(error)}`;
        console.error(`[Indexer] ${errorMsg}`);
        errors.push(errorMsg);

        // Don't continue if a chunk fails - we need sequential processing
        // Checkpoint was not advanced for this chunk (transaction rolled back)
        throw new Error(errorMsg);
      }

      currentBlock = endBlock + 1n;
    }

    return {
      contract: config.address,
      chainId: config.chainId,
      startBlock: fromBlock,
      endBlock: lastCompletedBlock,
      eventsIndexed: totalEventsIndexed,
      timeTaken: Date.now() - startTime,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    errors.push(errorMsg);

    return {
      contract: config.address,
      chainId: config.chainId,
      startBlock: 0n,
      endBlock: 0n,
      eventsIndexed: 0,
      timeTaken: Date.now() - startTime,
      errors,
    };
  }
}

/**
 * Fetch logs with retry logic
 */
async function fetchLogsWithRetry(
  client: ReturnType<typeof getPublicClient>,
  config: ContractConfig,
  fromBlock: bigint,
  toBlock: bigint,
  attempt = 1
): Promise<Log[]> {
  try {
    // Build event signatures from config
    const eventSignatures = config.events.map((eventName) => {
      const abiEvent = (config.abi as any[]).find(
        (item) => item.type === 'event' && item.name === eventName
      );
      if (!abiEvent) {
        throw new Error(`Event ${eventName} not found in ABI`);
      }
      return parseAbiItem(
        `event ${eventName}(${abiEvent.inputs
          .map((i: any) => `${i.indexed ? 'indexed ' : ''}${i.type} ${i.name}`)
          .join(', ')})`
      );
    });

    const logs = await client.getLogs({
      address: config.address,
      events: eventSignatures,
      fromBlock,
      toBlock,
    });

    return logs;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    // Don't burn retries on non-transient RPC policy errors (e.g. archive node required)
    if (
      msg.toLowerCase().includes('archive requests require') ||
      attempt >= MAX_RETRIES
    ) {
      throw error;
    }

    const delay = Math.pow(2, attempt) * 1000;
    console.warn(
      `[Indexer] getLogs failed (attempt ${attempt}/${MAX_RETRIES}), retrying in ${delay}ms...`,
      msg
    );

    await new Promise((resolve) => setTimeout(resolve, delay));
    return fetchLogsWithRetry(client, config, fromBlock, toBlock, attempt + 1);
  }
}

/**
 * Parse a raw log into a ChainEvent
 */
function parseLogToEvent(config: ContractConfig, log: Log): ChainEvent {
  const decoded = decodeEventLog({
    abi: config.abi,
    data: log.data,
    topics: log.topics,
  });

  return {
    chainId: config.chainId,
    contract: config.address,
    eventName: String(decoded.eventName || 'Unknown'),
    blockNumber: log.blockNumber!,
    blockHash: (log.blockHash || '0x') as Hex,
    transactionHash: (log.transactionHash || '0x') as Hex,
    logIndex: Number(log.logIndex),
    args: (decoded.args || {}) as Record<string, unknown>,
    indexedAt: new Date(),
  };
}

/**
 * Process events and store in a single transaction with monotonic checkpoint update.
 * Uses GREATEST(...) so historical replays never move an active live checkpoint backwards.
 */
async function processAndStoreEvents(
  chainId: number,
  contract: Address,
  events: ChainEvent[],
  newCheckpoint: bigint,
  blockTimestamps: Map<bigint, bigint>,
  txSenders: Map<string, Address>,
  skipCheckpointUpdate: boolean
): Promise<{ eventsInserted: number }> {
  const { db: dbInstance } = await import('@cryptoart/db/client');
  const { indexedContracts } = await import('@cryptoart/db');

  return await dbInstance.transaction(async (tx) => {
    let eventsInserted = 0;
    if (events.length > 0) {
      const { chainEvents } = await import('../schema');
      const { serializeBigInt } = await import('./database');

      const values = events.map((event) => ({
        chainId: event.chainId,
        contract: event.contract.toLowerCase(),
        eventName: event.eventName,
        blockNumber: event.blockNumber,
        blockHash: event.blockHash,
        transactionHash: event.transactionHash,
        logIndex: event.logIndex,
        args: serializeBigInt(event.args),
        indexedAt: new Date(),
      }));

      const inserted = await tx
        .insert(chainEvents)
        .values(values)
        .onConflictDoNothing()
        .returning({ logIndex: chainEvents.logIndex });

      eventsInserted = Array.isArray(inserted) ? inserted.length : 0;
    }

    for (const event of events) {
      const timestamp = blockTimestamps.get(event.blockNumber);
      if (timestamp === undefined) {
        throw new Error(`Missing block timestamp for block ${event.blockNumber}`);
      }

      try {
        const marketplace = event.contract;
        switch (event.eventName) {
          case 'CreateListing': {
            const txSender = txSenders.get(event.transactionHash.toLowerCase());
            await processCreateListing(
              tx,
              chainId,
              event.args as any,
              event.blockNumber,
              timestamp,
              marketplace,
              txSender
            );
            break;
          }
          case 'CreateListingTokenDetails':
            await processCreateListingTokenDetails(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'CreateListingFees':
            await processCreateListingFees(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'BidEvent':
            await processBidEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, event.transactionHash, event.logIndex, marketplace);
            break;
          case 'PurchaseEvent':
            await processPurchaseEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, event.transactionHash, event.logIndex, marketplace);
            break;
          case 'OfferEvent':
            await processOfferEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, event.transactionHash, event.logIndex);
            break;
          case 'RescindOfferEvent':
            await processRescindOfferEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'AcceptOfferEvent':
            await processAcceptOfferEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'ModifyListing':
            await processModifyListing(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'CancelListing':
            await processCancelListing(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'FinalizeListing':
            await processFinalizeListing(tx, chainId, event.args as any, event.blockNumber, timestamp, marketplace);
            break;
          case 'Escrow':
            await processEscrowEvent(tx, chainId, event.args as any, event.blockNumber, timestamp, event.transactionHash, event.logIndex);
            break;
        }
      } catch (error) {
        console.error(
          `[Indexer] Error processing event ${event.eventName} at ${event.transactionHash}:${event.logIndex}:`,
          error
        );
        throw error; // Rollback transaction on processing error
      }
    }

    if (!skipCheckpointUpdate) {
      const normalizedContract = contract.toLowerCase();
      const checkpointNum = Number(newCheckpoint);
      await tx
        .insert(indexedContracts)
        .values({
          contractAddress: normalizedContract,
          chainId,
          lastIndexedBlock: checkpointNum,
          status: 'active',
          contractType: 'marketplace',
          discoveredAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [indexedContracts.contractAddress, indexedContracts.chainId],
          set: {
            lastIndexedBlock: sql`GREATEST(${indexedContracts.lastIndexedBlock}, ${checkpointNum})`,
          },
        });
    }

    return { eventsInserted };
  });
}

/**
 * Backfill events from contract deploy block to target/head block.
 * Never rewinds an already-higher live checkpoint.
 */
export async function backfillContract(
  config: ContractConfig,
  options?: Omit<IndexContractOptions, 'fromBlock'> & { fromBlock?: bigint }
): Promise<IndexingResult> {
  console.log(`[Indexer] Starting backfill for ${config.label || config.address}`);

  return await indexContract(config, {
    ...options,
    fromBlock: options?.fromBlock ?? config.startBlock,
  });
}

/**
 * Index all configured contracts.
 * - `parallel: true` runs each chain concurrently (recommended for cron so one chain never starves another)
 * - `parallel: false` splits remaining wall-clock budget fairly across remaining contracts
 */
export async function indexAllContracts(
  configs: ContractConfig[],
  options?: {
    maxBlockRange?: number;
    parallel?: boolean;
    deadlineMs?: number;
  }
): Promise<IndexingResult[]> {
  if (options?.parallel) {
    return await Promise.all(
      configs.map((config) => indexContract(config, options))
    );
  }

  const results: IndexingResult[] = [];
  for (let i = 0; i < configs.length; i++) {
    const config = configs[i]!;
    let contractDeadline = options?.deadlineMs;
    if (options?.deadlineMs !== undefined) {
      const remainingMs = options.deadlineMs - Date.now();
      if (remainingMs <= 0) {
        console.warn(
          `[Indexer] Time budget reached before ${config.label || config.address}; skipping remaining contracts`
        );
        break;
      }
      const remainingContracts = configs.length - i;
      contractDeadline = Date.now() + Math.floor(remainingMs / remainingContracts);
    }

    const result = await indexContract(config, {
      ...options,
      deadlineMs: contractDeadline,
    });
    results.push(result);
  }
  return results;
}
