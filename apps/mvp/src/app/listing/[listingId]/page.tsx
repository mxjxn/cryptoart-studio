import { Metadata } from "next";
import { APP_NAME } from "~/lib/constants";
import { CHAIN_ID } from "~/lib/contracts/marketplace";
import { getMiniAppEmbedMetadata, normalizeUrl } from "~/lib/utils";
import { getRequestSiteUrl } from "~/lib/server/request-site-url";
import { prepareListingDetailPage } from "~/lib/server/listing-detail-page";
import AuctionDetailClient from "./AuctionDetailClient";

// ISR: serve cached HTML and revalidate enriched listing payloads on the same cadence as API cache.
export const revalidate = 120;

interface ListingPageProps {
  params: Promise<{ listingId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export async function generateMetadata({ params }: ListingPageProps): Promise<Metadata> {
  let listingId: string = 'unknown';
  try {
    const resolvedParams = await params;
    listingId = resolvedParams.listingId;

    const siteUrl = await getRequestSiteUrl();
    const ogPath = `/listing/${listingId}/opengraph-image?chainId=${CHAIN_ID}`;
    const listingImageUrl = normalizeUrl(siteUrl, ogPath);
    const listingPageUrl = normalizeUrl(siteUrl, `/listing/${listingId}`);

    const title = `Listing #${listingId} | ${APP_NAME}`;
    const description = "View listing details and place bids";

    const miniappMetadata = getMiniAppEmbedMetadata(
      listingImageUrl,
      listingPageUrl,
      false,
      listingImageUrl,
      "View Listing"
    );
    const frameMetadata = getMiniAppEmbedMetadata(
      listingImageUrl,
      listingPageUrl,
      true,
      listingImageUrl,
      "View Listing"
    );
    
    return {
      metadataBase: new URL(siteUrl),
      title,
      description,
      openGraph: {
        title,
        description,
        images: [
          {
            url: ogPath,
            width: 1200,
            height: 800,
          },
        ],
      },
      other: {
        "fc:miniapp": JSON.stringify(miniappMetadata),
        "fc:frame": JSON.stringify(frameMetadata),
      },
    };
  } catch (error) {
    console.error(`[generateMetadata] Error generating metadata:`, error);
    const listingIdFallback = listingId || 'unknown';
    return {
      title: `Listing #${listingIdFallback} | ${APP_NAME}`,
      description: "View listing details and place bids",
    };
  }
}

export default async function ListingPage({ params, searchParams }: ListingPageProps) {
  let listingId: string;
  try {
    const resolvedParams = await params;
    listingId = resolvedParams.listingId;
  } catch (error) {
    console.error(`[ListingPage] Error getting listing ID:`, error);
    return (
      <div className="listing-detail-page min-h-screen bg-neutral-50 text-neutral-900 flex items-center justify-center">
        <p className="text-neutral-600">Invalid listing ID</p>
      </div>
    );
  }

  const resolvedSearchParams = await searchParams;
  const currentPath = `/listing/${listingId}`;

  const { initialAuction } = await prepareListingDetailPage({
    listingId,
    currentPath,
    searchParams: resolvedSearchParams,
  });

  return (
    <AuctionDetailClient listingId={listingId} initialAuction={initialAuction} />
  );
}