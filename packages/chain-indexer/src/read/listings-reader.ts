import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@cryptoart/db/client';
import { bids, listings, purchases, type Bid } from '../schema';
import { SNAPSHOT_BID_TX_PREFIX } from '../indexer/processors';
import { mapListingRow, type SubgraphLikeListing } from './listing-map';

/** Production mainnets queried on unscoped reads (excludes Base Sepolia 84532 by default). */
export const DEFAULT_READ_CHAIN_IDS = [8453, 1] as const;

function chainIdsToQuery(chainIdFilter?: number): number[] {
  if (chainIdFilter != null) return [chainIdFilter];
  return [...DEFAULT_READ_CHAIN_IDS];
}

async function loadBidsForListings(
  keys: Array<{ chainId: number; listingId: string }>
): Promise<Map<string, Bid[]>> {
  const byKey = new Map<string, Bid[]>();
  if (keys.length === 0) return byKey;

  const chainIds = [...new Set(keys.map((k) => k.chainId))];
  const listingIds = [...new Set(keys.map((k) => k.listingId))];

  const rows = await db
    .select()
    .from(bids)
    .where(
      and(inArray(bids.chainId, chainIds), inArray(bids.listingId, listingIds))
    );

  for (const row of rows) {
    const key = `${row.chainId}:${String(row.listingId)}`;
    const list = byKey.get(key) ?? [];
    list.push(row);
    byKey.set(key, list);
  }

  // If real on-chain bids exist for a listing, suppress any synthetic snapshot bid row
  for (const [key, list] of byKey.entries()) {
    const hasRealBid = list.some((b) => !b.transactionHash.startsWith(SNAPSHOT_BID_TX_PREFIX));
    if (hasRealBid) {
      byKey.set(
        key,
        list.filter((b) => !b.transactionHash.startsWith(SNAPSHOT_BID_TX_PREFIX))
      );
    }
  }

  return byKey;
}

export async function fetchIndexerListingsByListingId(
  listingId: string,
  chainIdFilter?: number
): Promise<SubgraphLikeListing[]> {
  const chains = chainIdsToQuery(chainIdFilter);
  const listingIdNum = parseInt(listingId, 10);
  const isNumeric = !Number.isNaN(listingIdNum);

  const conditions = [inArray(listings.chainId, chains)];
  if (isNumeric) {
    conditions.push(eq(listings.listingId, String(listingIdNum)));
  } else {
    conditions.push(eq(listings.listingId, listingId));
  }

  const rows = await db.select().from(listings).where(and(...conditions));
  const bidMap = await loadBidsForListings(
    rows.map((r) => ({ chainId: r.chainId, listingId: String(r.listingId) }))
  );

  return rows.map((row) => {
    const key = `${row.chainId}:${String(row.listingId)}`;
    return mapListingRow(row, bidMap.get(key) ?? [], row.chainId);
  });
}

/**
 * Active, non-finalized listings across configured marketplaces (mirrors subgraph active query).
 */
export async function fetchActiveListingsFromIndexer(
  first: number,
  skip: number,
  chainIdFilter?: number
): Promise<SubgraphLikeListing[]> {
  const chains = chainIdsToQuery(chainIdFilter);
  const limit = Math.min(Math.max(first, 0), 1000);

  const rows = await db
    .select()
    .from(listings)
    .where(
      and(
        inArray(listings.chainId, chains),
        eq(listings.status, 'ACTIVE'),
        eq(listings.finalized, 0)
      )
    )
    .orderBy(desc(listings.createdAt))
    .limit(limit)
    .offset(Math.max(skip, 0));

  const bidMap = await loadBidsForListings(
    rows.map((r) => ({ chainId: r.chainId, listingId: String(r.listingId) }))
  );

  return rows.map((row) => {
    const key = `${row.chainId}:${String(row.listingId)}`;
    return mapListingRow(row, bidMap.get(key) ?? [], row.chainId);
  });
}

export type SubgraphLikePurchase = {
  id: string;
  buyer: string;
  count: number;
  amount: string;
  timestamp: string;
  transactionHash: string;
};

/**
 * Fetch purchases for a listing grouped by chain (mirrors `/api/listings/[listingId]/purchases`).
 */
export async function fetchIndexerPurchasesByListingId(
  listingId: string,
  chainIdFilter?: number
): Promise<Array<{ chainId: number; purchases: SubgraphLikePurchase[] }>> {
  const chains = chainIdsToQuery(chainIdFilter);
  const listingIdNum = parseInt(listingId, 10);
  const normalizedId = !Number.isNaN(listingIdNum) ? String(listingIdNum) : listingId;

  const rows = await db
    .select()
    .from(purchases)
    .where(
      and(
        inArray(purchases.chainId, chains),
        eq(purchases.listingId, normalizedId)
      )
    )
    .orderBy(desc(purchases.timestamp))
    .limit(1000);

  const byChain = new Map<number, SubgraphLikePurchase[]>();
  for (const cid of chains) {
    byChain.set(cid, []);
  }

  for (const row of rows) {
    const list = byChain.get(row.chainId) ?? [];
    list.push({
      id: `${row.transactionHash}-${row.logIndex}`,
      buyer: row.buyer,
      count: row.count,
      amount: String(row.amount),
      timestamp: typeof row.timestamp === 'bigint' ? row.timestamp.toString() : String(row.timestamp),
      transactionHash: row.transactionHash,
    });
    byChain.set(row.chainId, list);
  }

  return chains.map((chainId) => ({
    chainId,
    purchases: byChain.get(chainId) ?? [],
  }));
}
