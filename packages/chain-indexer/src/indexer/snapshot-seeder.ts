import type { Address } from 'viem';
import { and, eq, notLike, sql } from 'drizzle-orm';
import { db } from '@cryptoart/db/client';
import { indexedContracts } from '@cryptoart/db';
import { bids, listings } from '../schema';
import { getPublicClient, getSafeBlockNumber } from './client';
import { SNAPSHOT_BID_TX_PREFIX } from './processors';
import type { ContractConfig } from '../types/events';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Minimal getListing ABI matching Manifold IMarketplaceCore. */
export const GET_LISTING_ABI = [
  {
    type: 'function',
    name: 'getListing',
    inputs: [{ name: 'listingId', type: 'uint40', internalType: 'uint40' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        internalType: 'struct IMarketplaceCore.Listing',
        components: [
          { name: 'id', type: 'uint256', internalType: 'uint256' },
          { name: 'seller', type: 'address', internalType: 'address payable' },
          { name: 'finalized', type: 'bool', internalType: 'bool' },
          { name: 'totalSold', type: 'uint24', internalType: 'uint24' },
          { name: 'marketplaceBPS', type: 'uint16', internalType: 'uint16' },
          { name: 'referrerBPS', type: 'uint16', internalType: 'uint16' },
          {
            name: 'details',
            type: 'tuple',
            internalType: 'struct MarketplaceLib.ListingDetails',
            components: [
              { name: 'initialAmount', type: 'uint256', internalType: 'uint256' },
              { name: 'type_', type: 'uint8', internalType: 'enum MarketplaceLib.ListingType' },
              { name: 'totalAvailable', type: 'uint24', internalType: 'uint24' },
              { name: 'totalPerSale', type: 'uint24', internalType: 'uint24' },
              { name: 'extensionInterval', type: 'uint16', internalType: 'uint16' },
              { name: 'minIncrementBPS', type: 'uint16', internalType: 'uint16' },
              { name: 'erc20', type: 'address', internalType: 'address' },
              { name: 'identityVerifier', type: 'address', internalType: 'address' },
              { name: 'startTime', type: 'uint48', internalType: 'uint48' },
              { name: 'endTime', type: 'uint48', internalType: 'uint48' },
            ],
          },
          {
            name: 'token',
            type: 'tuple',
            internalType: 'struct MarketplaceLib.TokenDetails',
            components: [
              { name: 'id', type: 'uint256', internalType: 'uint256' },
              { name: 'address_', type: 'address', internalType: 'address' },
              { name: 'spec', type: 'uint8', internalType: 'enum TokenLib.Spec' },
              { name: 'lazy', type: 'bool', internalType: 'bool' },
            ],
          },
          {
            name: 'receivers',
            type: 'tuple[]',
            internalType: 'struct MarketplaceLib.ListingReceiver[]',
            components: [
              { name: 'receiver', type: 'address', internalType: 'address payable' },
              { name: 'receiverBPS', type: 'uint16', internalType: 'uint16' },
            ],
          },
          {
            name: 'fees',
            type: 'tuple',
            internalType: 'struct MarketplaceLib.DeliveryFees',
            components: [
              { name: 'deliverBPS', type: 'uint16', internalType: 'uint16' },
              { name: 'deliverFixed', type: 'uint240', internalType: 'uint240' },
            ],
          },
          {
            name: 'bid',
            type: 'tuple',
            internalType: 'struct MarketplaceLib.Bid',
            components: [
              { name: 'amount', type: 'uint256', internalType: 'uint256' },
              { name: 'bidder', type: 'address', internalType: 'address payable' },
              { name: 'delivered', type: 'bool', internalType: 'bool' },
              { name: 'settled', type: 'bool', internalType: 'bool' },
              { name: 'refunded', type: 'bool', internalType: 'bool' },
              { name: 'timestamp', type: 'uint48', internalType: 'uint48' },
              { name: 'referrer', type: 'address', internalType: 'address payable' },
            ],
          },
          { name: 'offersAccepted', type: 'bool', internalType: 'bool' },
        ],
      },
    ],
    stateMutability: 'view',
  },
] as const;

export interface OnChainListingStruct {
  id: bigint;
  seller: Address;
  finalized: boolean;
  totalSold: number;
  marketplaceBPS: number;
  referrerBPS: number;
  details: {
    initialAmount: bigint;
    type_: number;
    totalAvailable: number;
    totalPerSale: number;
    extensionInterval: number;
    minIncrementBPS: number;
    erc20: Address;
    identityVerifier: Address;
    startTime: number | bigint;
    endTime: number | bigint;
  };
  token: {
    id: bigint;
    address_: Address;
    spec: number;
    lazy: boolean;
  };
  fees: {
    deliverBPS: number;
    deliverFixed: bigint;
  };
  bid: {
    amount: bigint;
    bidder: Address;
    delivered: boolean;
    settled: boolean;
    refunded: boolean;
    timestamp: number | bigint;
    referrer: Address;
  };
}

/**
 * Derive subgraph-compatible status from an on-chain getListing() snapshot.
 * Manifold sets finalized=true on both finalize and cancel; cancelled listings
 * have totalSold=0, no active bid, and endTime <= startTime (cancel clamps endTime).
 */
export function inferSnapshotStatus(listing: OnChainListingStruct): 'ACTIVE' | 'FINALIZED' | 'CANCELLED' {
  if (!listing.finalized) return 'ACTIVE';
  const startTime = BigInt(listing.details.startTime);
  const endTime = BigInt(listing.details.endTime);
  if (
    Number(listing.totalSold) === 0 &&
    listing.bid.amount === 0n &&
    endTime <= startTime
  ) {
    return 'CANCELLED';
  }
  return 'FINALIZED';
}

/**
 * Estimate a sensible createdAt date from an on-chain listing snapshot when
 * CreateListing logs have not been backfilled yet.
 */
export function estimateSnapshotCreatedAt(
  listing: OnChainListingStruct,
  fallbackNow: Date
): Date {
  const startTime = Number(listing.details.startTime);
  // Absolute unix timestamps are > year 2020 (1577836800)
  if (startTime > 1_577_836_800) {
    return new Date(startTime * 1000);
  }
  const bidTs = Number(listing.bid.timestamp);
  if (bidTs > 1_577_836_800) {
    return new Date(bidTs * 1000);
  }
  return fallbackNow;
}

export function mapContractListingToRow(
  chainId: number,
  marketplace: Address,
  listingId: number,
  raw: OnChainListingStruct,
  snapshotBlock: bigint,
  now: Date = new Date()
) {
  const status = inferSnapshotStatus(raw);
  const hasBid = raw.bid.amount > 0n && raw.bid.bidder.toLowerCase() !== ZERO_ADDRESS;
  const createdAt = estimateSnapshotCreatedAt(raw, now);

  return {
    listingRow: {
      chainId,
      listingId: String(listingId),
      marketplace: marketplace.toLowerCase(),
      seller: raw.seller.toLowerCase(),
      tokenAddress: raw.token.address_.toLowerCase(),
      tokenId: raw.token.id.toString(),
      tokenSpec: Number(raw.token.spec),
      lazy: raw.token.lazy ? 1 : 0,
      listingType: Number(raw.details.type_),
      initialAmount: raw.details.initialAmount.toString(),
      totalAvailable: Number(raw.details.totalAvailable),
      totalPerSale: Number(raw.details.totalPerSale),
      totalSold: Number(raw.totalSold),
      startTime: BigInt(raw.details.startTime),
      endTime: BigInt(raw.details.endTime),
      extensionInterval: Number(raw.details.extensionInterval),
      minIncrementBPS: Number(raw.details.minIncrementBPS),
      erc20: raw.details.erc20.toLowerCase(),
      identityVerifier: raw.details.identityVerifier.toLowerCase(),
      marketplaceBPS: Number(raw.marketplaceBPS),
      referrerBPS: Number(raw.referrerBPS),
      deliverBPS: Number(raw.fees.deliverBPS),
      deliverFixed: raw.fees.deliverFixed.toString(),
      status,
      hasBid: hasBid ? 1 : 0,
      finalized: status === 'FINALIZED' ? 1 : 0,
      createdAt,
      createdAtBlock: 0n,
      updatedAt: now,
      updatedAtBlock: snapshotBlock,
    },
    highestBidRow: hasBid
      ? {
          chainId,
          listingId: String(listingId),
          referrer:
            raw.bid.referrer && raw.bid.referrer.toLowerCase() !== ZERO_ADDRESS
              ? raw.bid.referrer.toLowerCase()
              : null,
          bidder: raw.bid.bidder.toLowerCase(),
          amount: raw.bid.amount.toString(),
          timestamp: BigInt(raw.bid.timestamp),
          blockNumber: snapshotBlock,
          transactionHash: `${SNAPSHOT_BID_TX_PREFIX}${chainId}:${listingId}`,
          logIndex: 0,
        }
      : null,
  };
}

export interface SeedListingsOptions {
  /** Batch size for multicall getListing() reads (default: 50) */
  batchSize?: number;
  /** Advance indexed_contracts checkpoint to safeHead so live cron tracks forward events immediately */
  advanceCheckpoint?: boolean;
  /** Upper bound search safety cap (default: 50_000) */
  maxListingIdCap?: number;
  /** Fetch and map all on-chain listings without writing to the database */
  dryRun?: boolean;
}

export interface SeedListingsResult {
  chainId: number;
  marketplace: Address;
  highestListingId: number;
  listingsUpserted: number;
  snapshotBidsUpserted: number;
  statusCounts: { ACTIVE: number; FINALIZED: number; CANCELLED: number };
  snapshotBlock: bigint;
  checkpointAdvanced: boolean;
  dryRun: boolean;
  timeTaken: number;
}

/**
 * Fast on-chain snapshot seeder using `getListing()` multicalls.
 * Works on standard/free RPCs (no archive node required) and populates all listings
 * plus their current highest bid in seconds.
 */
export async function seedListingsFromContract(
  config: Pick<ContractConfig, 'chainId' | 'address' | 'label'>,
  options?: SeedListingsOptions
): Promise<SeedListingsResult> {
  const startTime = Date.now();
  const batchSize = options?.batchSize ?? 50;
  const maxCap = options?.maxListingIdCap ?? 50_000;
  const client = getPublicClient(config.chainId);
  const safeHead = await getSafeBlockNumber(config.chainId);

  async function listingExists(id: number): Promise<boolean> {
    try {
      const res = (await client.readContract({
        address: config.address,
        abi: GET_LISTING_ABI,
        functionName: 'getListing',
        args: [id],
      })) as unknown as OnChainListingStruct;
      return Boolean(res?.seller && res.seller.toLowerCase() !== ZERO_ADDRESS);
    } catch {
      return false;
    }
  }

  // Binary search highest sequential listingId
  let highestId = 0;
  if (await listingExists(1)) {
    let lo = 1;
    let hi = 2;
    while (hi <= maxCap && (await listingExists(hi))) {
      lo = hi;
      hi *= 2;
    }
    hi = Math.min(hi, maxCap + 1);
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (await listingExists(mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    highestId = lo;
  }

  let listingsUpserted = 0;
  let snapshotBidsUpserted = 0;
  const statusCounts = { ACTIVE: 0, FINALIZED: 0, CANCELLED: 0 };
  const dryRun = options?.dryRun ?? false;
  const now = new Date();
  // Track last observed on-chain timestamp across the sequential 1..N sweep so unstarted
  // start-on-first-bid listings (startTime=0, no bids) stay ordered near their neighbors
  // instead of jumping to the top of newest-first feeds with `now`.
  let lastKnownCreatedAt: Date | null = null;

  for (let startId = 1; startId <= highestId; startId += batchSize) {
    const endId = Math.min(startId + batchSize - 1, highestId);
    const ids: number[] = [];
    for (let id = startId; id <= endId; id++) ids.push(id);

    const mcResults = await client.multicall({
      contracts: ids.map((id) => ({
        address: config.address,
        abi: GET_LISTING_ABI,
        functionName: 'getListing' as const,
        args: [id] as const,
      })),
    });

    const mappedBatch: Array<
      { id: number } & ReturnType<typeof mapContractListingToRow>
    > = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const r = mcResults[i];
      if (!r || r.status !== 'success') continue;
      const raw = r.result as unknown as OnChainListingStruct;
      if (!raw?.seller || raw.seller.toLowerCase() === ZERO_ADDRESS) continue;

      const fallbackCreatedAt = lastKnownCreatedAt
        ? new Date(lastKnownCreatedAt.getTime() + 1000)
        : new Date(now.getTime() - (highestId - id + 1) * 60_000);

      const mapped = mapContractListingToRow(
        config.chainId,
        config.address,
        id,
        raw,
        safeHead,
        fallbackCreatedAt
      );
      // Keep updatedAt as the actual snapshot wall-clock time
      mapped.listingRow.updatedAt = now;
      if (mapped.listingRow.createdAt.getTime() <= now.getTime()) {
        lastKnownCreatedAt = mapped.listingRow.createdAt;
      }
      statusCounts[mapped.listingRow.status]++;
      mappedBatch.push({ id, ...mapped });
    }

    if (dryRun) {
      listingsUpserted += mappedBatch.length;
      snapshotBidsUpserted += mappedBatch.filter((m) => m.highestBidRow !== null).length;
      continue;
    }

    await db.transaction(async (tx) => {
      for (const { id, listingRow, highestBidRow } of mappedBatch) {
        await tx
          .insert(listings)
          .values(listingRow)
          .onConflictDoUpdate({
            target: [listings.chainId, listings.listingId, listings.marketplace],
            set: {
              seller: listingRow.seller,
              tokenAddress: listingRow.tokenAddress,
              tokenId: listingRow.tokenId,
              tokenSpec: listingRow.tokenSpec,
              lazy: listingRow.lazy,
              listingType: listingRow.listingType,
              initialAmount: listingRow.initialAmount,
              totalAvailable: listingRow.totalAvailable,
              totalPerSale: listingRow.totalPerSale,
              totalSold: listingRow.totalSold,
              startTime: listingRow.startTime,
              endTime: listingRow.endTime,
              extensionInterval: listingRow.extensionInterval,
              minIncrementBPS: listingRow.minIncrementBPS,
              erc20: listingRow.erc20,
              identityVerifier: listingRow.identityVerifier,
              marketplaceBPS: listingRow.marketplaceBPS,
              referrerBPS: listingRow.referrerBPS,
              deliverBPS: listingRow.deliverBPS,
              deliverFixed: listingRow.deliverFixed,
              status: listingRow.status,
              hasBid: listingRow.hasBid,
              finalized: listingRow.finalized,
              // Preserve authoritative log-indexed createdAt/createdAtBlock if already populated
              updatedAt: listingRow.updatedAt,
              updatedAtBlock: sql`GREATEST(${listings.updatedAtBlock}, ${Number(safeHead)})`,
            },
          });
        listingsUpserted++;

        if (highestBidRow) {
          // Only insert synthetic snapshot bid if no real on-chain bid rows exist yet for this listing
          const realBids = await tx
            .select({ logIndex: bids.logIndex })
            .from(bids)
            .where(
              and(
                eq(bids.chainId, config.chainId),
                eq(bids.listingId, String(id)),
                notLike(bids.transactionHash, `${SNAPSHOT_BID_TX_PREFIX}%`)
              )
            )
            .limit(1);

          if (realBids.length === 0) {
            await tx
              .insert(bids)
              .values(highestBidRow)
              .onConflictDoUpdate({
                target: [bids.chainId, bids.transactionHash, bids.logIndex],
                set: {
                  bidder: highestBidRow.bidder,
                  referrer: highestBidRow.referrer,
                  amount: highestBidRow.amount,
                  timestamp: highestBidRow.timestamp,
                  blockNumber: highestBidRow.blockNumber,
                },
              });
            snapshotBidsUpserted++;
          }
        }
      }
    });
  }

  let checkpointAdvanced = false;
  if (!dryRun && options?.advanceCheckpoint) {
    const checkpointNum = Number(safeHead);
    await db
      .insert(indexedContracts)
      .values({
        contractAddress: config.address.toLowerCase(),
        chainId: config.chainId,
        lastIndexedBlock: checkpointNum,
        status: 'active',
        contractType: 'marketplace',
        discoveredAt: now,
      })
      .onConflictDoUpdate({
        target: [indexedContracts.contractAddress, indexedContracts.chainId],
        set: {
          lastIndexedBlock: sql`GREATEST(${indexedContracts.lastIndexedBlock}, ${checkpointNum})`,
        },
      });
    checkpointAdvanced = true;
  }

  return {
    chainId: config.chainId,
    marketplace: config.address,
    highestListingId: highestId,
    listingsUpserted,
    snapshotBidsUpserted,
    statusCounts,
    snapshotBlock: safeHead,
    checkpointAdvanced,
    dryRun,
    timeTaken: Date.now() - startTime,
  };
}
