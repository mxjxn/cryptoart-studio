import { redirect } from "next/navigation";
import {
  getHiddenUserAddresses,
  isListingBlockedFromProduct,
  resolveListingFromSubgraph,
} from "~/lib/server/auction";
import { isAmbiguousListingError } from "~/lib/auction-errors";
import {
  canonicalListingDetailPath,
  parseListingChainIdQueryParam,
} from "~/lib/listing-chain-paths";
import type { EnrichedAuctionData } from "~/lib/types";
import { loadEnrichedListingForPage } from "~/lib/server/listing-detail-cache";

export function queryStringWithoutChainId(searchParams: {
  [key: string]: string | string[] | undefined;
}): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (key === "chainId") continue;
    if (typeof value === "string") {
      qs.set(key, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        qs.append(key, item);
      }
    }
  }
  return qs.toString();
}

export type ListingDetailPageData = {
  listingId: string;
  initialAuction: EnrichedAuctionData | null;
  listingApiChainId?: number;
};

/**
 * Resolves redirects, loads enriched listing data server-side, and returns props for the client page.
 */
export async function prepareListingDetailPage(options: {
  listingId: string;
  currentPath: string;
  searchParams: { [key: string]: string | string[] | undefined };
  listingApiChainId?: number;
}): Promise<ListingDetailPageData> {
  const { listingId, currentPath, searchParams, listingApiChainId } = options;

  const chainIdFromQuery = parseListingChainIdQueryParam(
    typeof searchParams.chainId === "string" ? searchParams.chainId : undefined
  );
  const trailingQuery = queryStringWithoutChainId(searchParams);

  if (chainIdFromQuery != null) {
    const canonicalPath = canonicalListingDetailPath(chainIdFromQuery, listingId);
    if (canonicalPath !== currentPath) {
      redirect(trailingQuery ? `${canonicalPath}?${trailingQuery}` : canonicalPath);
    }
  }

  let resolvedChainId: number | undefined = listingApiChainId;

  try {
    const listing = await resolveListingFromSubgraph(
      listingId,
      resolvedChainId ?? chainIdFromQuery ?? undefined
    );
    if (listing) {
      const hidden = await getHiddenUserAddresses();
      if (!isListingBlockedFromProduct(listing, hidden)) {
        const rawCid = listing.chainId;
        const cid =
          typeof rawCid === "number"
            ? rawCid
            : parseInt(String(rawCid ?? ""), 10);
        if (Number.isFinite(cid)) {
          const canonicalListingPath = canonicalListingDetailPath(
            cid,
            String(listing.listingId ?? listingId)
          );
          if (canonicalListingPath !== currentPath) {
            redirect(
              trailingQuery
                ? `${canonicalListingPath}?${trailingQuery}`
                : canonicalListingPath
            );
          }
          if (resolvedChainId == null) {
            resolvedChainId = cid;
          }
        }
      }
    }
  } catch (e) {
    if (!isAmbiguousListingError(e)) {
      console.warn(
        `[listing/${listingId}] resolveListingFromSubgraph failed, falling through to enrichment:`,
        e
      );
    }
  }

  const chainForEnrichment = resolvedChainId ?? listingApiChainId ?? chainIdFromQuery ?? null;
  let initialAuction: EnrichedAuctionData | null = null;

  try {
    initialAuction = await loadEnrichedListingForPage(listingId, chainForEnrichment);
  } catch (e) {
    if (!isAmbiguousListingError(e)) {
      console.warn(`[listing/${listingId}] loadEnrichedListingForPage failed:`, e);
    }
  }

  return {
    listingId,
    initialAuction,
    listingApiChainId,
  };
}