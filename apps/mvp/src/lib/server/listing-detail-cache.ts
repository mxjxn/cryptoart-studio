import { unstable_cache } from "next/cache";
import type { EnrichedAuctionData } from "~/lib/types";
import { getAuctionServer } from "~/lib/server/auction";

/** Bust Data Cache when gateway / access token env changes (avoids stale "no image" payloads). */
export function auctionFetchCacheIdentity(): string {
  return [
    process.env.PINATA_GATEWAY_URL || "",
    process.env.NEXT_PUBLIC_PINATA_GATEWAY_URL || "",
    process.env.PINATA_GATEWAY_ACCESS_TOKEN || "",
    process.env.PINATA_GATEWAY_KEY || "",
    "v4",
  ].join("|");
}

async function fetchEnrichedListing(
  listingId: string,
  chainId?: number
): Promise<EnrichedAuctionData | null> {
  return getAuctionServer(listingId, chainId != null ? { chainId } : undefined);
}

/**
 * Cached enriched listing (subgraph + metadata + thumbnails).
 * Only use when `chainId` is known — same listingId can exist on multiple chains.
 */
export const getCachedEnrichedListing = unstable_cache(
  async (listingId: string, chainId: number, _mediaEnvKey: string) => {
    return fetchEnrichedListing(listingId, chainId);
  },
  ["auction-data"],
  {
    revalidate: 120,
    tags: ["auction"],
  }
);

export async function loadEnrichedListingForPage(
  listingId: string,
  chainId?: number | null
): Promise<EnrichedAuctionData | null> {
  if (chainId != null && Number.isFinite(chainId)) {
    return getCachedEnrichedListing(listingId, chainId, auctionFetchCacheIdentity());
  }
  return fetchEnrichedListing(listingId);
}

/** Browser/CDN hint for successful listing JSON responses (not force-refresh). */
export const LISTING_JSON_CACHE_CONTROL =
  "public, s-maxage=120, stale-while-revalidate=300";