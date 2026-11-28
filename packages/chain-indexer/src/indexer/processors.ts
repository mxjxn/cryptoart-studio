import { and, eq, like, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import {
  listings,
  bids,
  purchases,
  offers,
  escrows,
} from '../schema';
import type {
  ListingCreatedArgs,
  ListingTokenDetailsArgs,
  ListingFeesArgs,
  BidEventArgs,
  PurchaseEventArgs,
  OfferEventArgs,
  RescindOfferEventArgs,
  AcceptOfferEventArgs,
  ModifyListingArgs,
  CancelListingArgs,
  FinalizeListingArgs,
  EscrowEventArgs,
} from '../types/events';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Prefix used for synthetic highest-bid rows created by the on-chain snapshot seeder. */
export const SNAPSHOT_BID_TX_PREFIX = 'snapshot:';

function toBigInt(value: bigint | number | string): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}

function toTimestampDate(timestampSeconds: bigint | number): Date {
  return new Date(Number(timestampSeconds) * 1000);
}

function listingWhere(chainId: number, listingId: string, marketplace: string) {
  return and(
    eq(listings.chainId, chainId),
    eq(listings.listingId, listingId),
    eq(listings.marketplace, marketplace)
  );
}

/**
 * Compute updated auction start/end times when a bid arrives.
 * Mirrors Manifold MarketplaceLib.bid():
 *  1. Start-on-first-bid (`!hasBid && startTime === 0n`): startTime = timestamp, endTime = duration + timestamp
 *  2. Anti-sniping (`extensionInterval > 0` and `endTime > timestamp` and `endTime - timestamp < extensionInterval`):
 *     endTime = timestamp + extensionInterval
 */
export function computeBidTimingUpdate(params: {
  hasBid: number;
  startTime: bigint;
  endTime: bigint;
  extensionInterval: number;
  bidTimestamp: bigint;
}): { startTime: bigint; endTime: bigint } {
  let nextStart = params.startTime;
  let nextEnd = params.endTime;

  if (params.hasBid === 0 && params.startTime === 0n) {
    nextStart = params.bidTimestamp;
    nextEnd = params.endTime + params.bidTimestamp;
  }

  if (params.extensionInterval > 0) {
    const ext = BigInt(params.extensionInterval);
    if (nextEnd > params.bidTimestamp && nextEnd - params.bidTimestamp < ext) {
      nextEnd = params.bidTimestamp + ext;
    }
  }

  return { startTime: nextStart, endTime: nextEnd };
}

/**
 * Process CreateListing event.
 * Note: MarketplaceLib's CreateListing event does not emit `seller`; pass `sellerOverride`
 * resolved from `tx.from` (matching the subgraph) or on-chain `getListing().seller`.
 */
export async function processCreateListing(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: ListingCreatedArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace?: string,
  sellerOverride?: string
): Promise<void> {
  const rawSeller = sellerOverride ?? args.seller;
  if (!rawSeller) {
    throw new Error(
      `[Processors] CreateListing for listingId=${String(args.listingId)} on chain ${chainId} is missing seller (pass tx.from as sellerOverride)`
    );
  }
  const normalizedSeller = rawSeller.toLowerCase();
  const normalizedErc20 = args.erc20 ? (args.erc20 as string).toLowerCase() : null;
  const normalizedVerifier = args.identityVerifier
    ? (args.identityVerifier as string).toLowerCase()
    : null;
  const normalizedMarketplace = (marketplace || ZERO_ADDRESS).toLowerCase();
  const tsDate = toTimestampDate(timestamp);
  const startTime = toBigInt(args.startTime);
  const endTime = toBigInt(args.endTime);

  await tx
    .insert(listings)
    .values({
      chainId,
      listingId: args.listingId.toString(),
      marketplace: normalizedMarketplace,
      seller: normalizedSeller,
      tokenAddress: ZERO_ADDRESS,
      tokenId: null,
      tokenSpec: 0,
      lazy: 0,
      listingType: Number(args.listingType),
      initialAmount: args.initialAmount.toString(),
      totalAvailable: Number(args.totalAvailable),
      totalPerSale: Number(args.totalPerSale),
      totalSold: 0,
      startTime,
      endTime,
      extensionInterval: Number(args.extensionInterval),
      minIncrementBPS: Number(args.minIncrementBPS),
      erc20: normalizedErc20,
      identityVerifier: normalizedVerifier,
      marketplaceBPS: Number(args.marketplaceBPS),
      referrerBPS: Number(args.referrerBPS),
      deliverBPS: 0,
      deliverFixed: '0',
      status: 'ACTIVE',
      hasBid: 0,
      finalized: 0,
      createdAt: tsDate,
      createdAtBlock: blockNumber,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .onConflictDoUpdate({
      target: [listings.chainId, listings.listingId, listings.marketplace],
      set: {
        seller: normalizedSeller,
        listingType: Number(args.listingType),
        initialAmount: args.initialAmount.toString(),
        totalAvailable: Number(args.totalAvailable),
        totalPerSale: Number(args.totalPerSale),
        startTime,
        endTime,
        extensionInterval: Number(args.extensionInterval),
        minIncrementBPS: Number(args.minIncrementBPS),
        erc20: normalizedErc20,
        identityVerifier: normalizedVerifier,
        marketplaceBPS: Number(args.marketplaceBPS),
        referrerBPS: Number(args.referrerBPS),
        createdAt: tsDate,
        createdAtBlock: blockNumber,
        updatedAt: tsDate,
        updatedAtBlock: blockNumber,
      },
    });
}

/**
 * Process CreateListingTokenDetails event.
 * Upserts so event emission order within the transaction can never silently drop token details.
 */
export async function processCreateListingTokenDetails(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: ListingTokenDetailsArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const normalizedAddress = (args.address_ as string).toLowerCase();
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .insert(listings)
    .values({
      chainId,
      listingId: args.listingId.toString(),
      marketplace: normalizedMarketplace,
      seller: ZERO_ADDRESS,
      tokenAddress: normalizedAddress,
      tokenId: args.id.toString(),
      tokenSpec: Number(args.spec),
      lazy: args.lazy ? 1 : 0,
      listingType: 0,
      initialAmount: '0',
      totalAvailable: 0,
      totalPerSale: 0,
      totalSold: 0,
      startTime: 0n,
      endTime: 0n,
      extensionInterval: 0,
      minIncrementBPS: 0,
      erc20: null,
      identityVerifier: null,
      marketplaceBPS: 0,
      referrerBPS: 0,
      deliverBPS: 0,
      deliverFixed: '0',
      status: 'ACTIVE',
      hasBid: 0,
      finalized: 0,
      createdAt: tsDate,
      createdAtBlock: blockNumber,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .onConflictDoUpdate({
      target: [listings.chainId, listings.listingId, listings.marketplace],
      set: {
        tokenAddress: normalizedAddress,
        tokenId: args.id.toString(),
        tokenSpec: Number(args.spec),
        lazy: args.lazy ? 1 : 0,
        updatedAt: tsDate,
        updatedAtBlock: blockNumber,
      },
    });
}

/**
 * Process CreateListingFees event.
 * Upserts so event emission order within the transaction can never silently drop fees.
 */
export async function processCreateListingFees(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: ListingFeesArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .insert(listings)
    .values({
      chainId,
      listingId: args.listingId.toString(),
      marketplace: normalizedMarketplace,
      seller: ZERO_ADDRESS,
      tokenAddress: ZERO_ADDRESS,
      tokenId: null,
      tokenSpec: 0,
      lazy: 0,
      listingType: 0,
      initialAmount: '0',
      totalAvailable: 0,
      totalPerSale: 0,
      totalSold: 0,
      startTime: 0n,
      endTime: 0n,
      extensionInterval: 0,
      minIncrementBPS: 0,
      erc20: null,
      identityVerifier: null,
      marketplaceBPS: 0,
      referrerBPS: 0,
      deliverBPS: Number(args.deliverBPS),
      deliverFixed: args.deliverFixed.toString(),
      status: 'ACTIVE',
      hasBid: 0,
      finalized: 0,
      createdAt: tsDate,
      createdAtBlock: blockNumber,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .onConflictDoUpdate({
      target: [listings.chainId, listings.listingId, listings.marketplace],
      set: {
        deliverBPS: Number(args.deliverBPS),
        deliverFixed: args.deliverFixed.toString(),
        updatedAt: tsDate,
        updatedAtBlock: blockNumber,
      },
    });
}

export async function processBidEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: BidEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  transactionHash: string,
  logIndex: number,
  marketplace: string
): Promise<void> {
  const listingIdStr = args.listingId.toString();
  const normalizedBidder = (args.bidder as string).toLowerCase();
  const normalizedReferrer = args.referrer ? (args.referrer as string).toLowerCase() : null;
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  // Dedupe on (chain_id, tx_hash, log_index) — skip listing mutation if already seen
  const existing = await tx
    .select({ logIndex: bids.logIndex })
    .from(bids)
    .where(
      and(
        eq(bids.chainId, chainId),
        eq(bids.transactionHash, transactionHash),
        eq(bids.logIndex, logIndex)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    return;
  }

  await tx.insert(bids).values({
    chainId,
    listingId: listingIdStr,
    referrer: normalizedReferrer,
    bidder: normalizedBidder,
    amount: args.amount.toString(),
    timestamp,
    blockNumber,
    transactionHash,
    logIndex,
  });

  // Remove any synthetic snapshot bid row for this listing once real on-chain bids arrive
  await tx
    .delete(bids)
    .where(
      and(
        eq(bids.chainId, chainId),
        eq(bids.listingId, listingIdStr),
        like(bids.transactionHash, `${SNAPSHOT_BID_TX_PREFIX}%`)
      )
    );

  const [currentListing] = await tx
    .select({
      hasBid: listings.hasBid,
      startTime: listings.startTime,
      endTime: listings.endTime,
      extensionInterval: listings.extensionInterval,
    })
    .from(listings)
    .where(listingWhere(chainId, listingIdStr, normalizedMarketplace))
    .limit(1);

  if (!currentListing) {
    return;
  }

  const timing = computeBidTimingUpdate({
    hasBid: currentListing.hasBid,
    startTime: toBigInt(currentListing.startTime),
    endTime: toBigInt(currentListing.endTime),
    extensionInterval: currentListing.extensionInterval,
    bidTimestamp: timestamp,
  });

  await tx
    .update(listings)
    .set({
      hasBid: 1,
      startTime: timing.startTime,
      endTime: timing.endTime,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, listingIdStr, normalizedMarketplace));
}

export async function processPurchaseEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: PurchaseEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  transactionHash: string,
  logIndex: number,
  marketplace: string
): Promise<void> {
  const listingIdStr = args.listingId.toString();
  const normalizedBuyer = (args.buyer as string).toLowerCase();
  const normalizedReferrer = args.referrer ? (args.referrer as string).toLowerCase() : null;
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);
  const purchaseCount = Number(args.count);

  // Dedupe: only bump total_sold when this purchase log is new
  const existing = await tx
    .select({ logIndex: purchases.logIndex })
    .from(purchases)
    .where(
      and(
        eq(purchases.chainId, chainId),
        eq(purchases.transactionHash, transactionHash),
        eq(purchases.logIndex, logIndex)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    return;
  }

  await tx.insert(purchases).values({
    chainId,
    listingId: listingIdStr,
    referrer: normalizedReferrer,
    buyer: normalizedBuyer,
    count: purchaseCount,
    amount: args.amount.toString(),
    timestamp,
    blockNumber,
    transactionHash,
    logIndex,
  });

  await tx
    .update(listings)
    .set({
      totalSold: sql`${listings.totalSold} + (${purchaseCount} * ${listings.totalPerSale})`,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, listingIdStr, normalizedMarketplace));
}

export async function processOfferEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: OfferEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  transactionHash: string,
  logIndex: number
): Promise<void> {
  const normalizedOfferer = (args.offerrer as string).toLowerCase();
  const normalizedReferrer = args.referrer ? (args.referrer as string).toLowerCase() : null;

  await tx
    .insert(offers)
    .values({
      chainId,
      listingId: args.listingId.toString(),
      referrer: normalizedReferrer,
      offerer: normalizedOfferer,
      amount: args.amount.toString(),
      status: 'PENDING',
      timestamp,
      blockNumber,
      transactionHash,
      logIndex,
      acceptedAt: null,
      rescindedAt: null,
    })
    .onConflictDoNothing();
}

export async function processRescindOfferEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: RescindOfferEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const listingIdStr = args.listingId.toString();
  const normalizedOfferer = (args.offerrer as string).toLowerCase();
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .update(offers)
    .set({
      status: 'RESCINDED',
      rescindedAt: timestamp,
    })
    .where(
      and(
        eq(offers.chainId, chainId),
        eq(offers.listingId, listingIdStr),
        eq(offers.offerer, normalizedOfferer),
        eq(offers.status, 'PENDING')
      )
    );

  await tx
    .update(listings)
    .set({
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, listingIdStr, normalizedMarketplace));
}

export async function processAcceptOfferEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: AcceptOfferEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const listingIdStr = args.listingId.toString();
  const normalizedOfferer = (args.offerrer as string).toLowerCase();
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .update(offers)
    .set({
      status: 'ACCEPTED',
      acceptedAt: timestamp,
    })
    .where(
      and(
        eq(offers.chainId, chainId),
        eq(offers.listingId, listingIdStr),
        eq(offers.offerer, normalizedOfferer),
        eq(offers.status, 'PENDING')
      )
    );

  await tx
    .update(listings)
    .set({
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, listingIdStr, normalizedMarketplace));
}

export async function processModifyListing(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: ModifyListingArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .update(listings)
    .set({
      initialAmount: args.initialAmount.toString(),
      startTime: toBigInt(args.startTime),
      endTime: toBigInt(args.endTime),
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, args.listingId.toString(), normalizedMarketplace));
}

export async function processCancelListing(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: CancelListingArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .update(listings)
    .set({
      status: 'CANCELLED',
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, args.listingId.toString(), normalizedMarketplace));
}

export async function processFinalizeListing(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: FinalizeListingArgs,
  blockNumber: bigint,
  timestamp: bigint,
  marketplace: string
): Promise<void> {
  const normalizedMarketplace = marketplace.toLowerCase();
  const tsDate = toTimestampDate(timestamp);

  await tx
    .update(listings)
    .set({
      status: 'FINALIZED',
      finalized: 1,
      updatedAt: tsDate,
      updatedAtBlock: blockNumber,
    })
    .where(listingWhere(chainId, args.listingId.toString(), normalizedMarketplace));
}

export async function processEscrowEvent(
  tx: PostgresJsDatabase<Record<string, never>> | any,
  chainId: number,
  args: EscrowEventArgs,
  blockNumber: bigint,
  timestamp: bigint,
  transactionHash: string,
  logIndex: number
): Promise<void> {
  const normalizedReceiver = (args.receiver as string).toLowerCase();
  const normalizedErc20 = (args.erc20 as string).toLowerCase();

  await tx
    .insert(escrows)
    .values({
      chainId,
      receiver: normalizedReceiver,
      erc20: normalizedErc20,
      amount: args.amount.toString(),
      timestamp,
      blockNumber,
      transactionHash,
      logIndex,
    })
    .onConflictDoNothing();
}
