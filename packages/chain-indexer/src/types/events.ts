import type { Address, Hex } from 'viem';

/**
 * Chain event as stored in the database
 * Generic shape for all indexed events
 */
export interface ChainEvent {
  chainId: number;
  contract: Address;
  eventName: string;
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
  args: Record<string, unknown>;
  indexedAt: Date;
}

/**
 * Indexer checkpoint tracking progress per contract/chain
 */
export interface IndexerCheckpoint {
  chainId: number;
  contract: Address;
  lastBlock: bigint;
  updatedAt: Date;
}

/**
 * Contract configuration for indexing
 */
export interface ContractConfig {
  chainId: number;
  address: Address;
  startBlock: bigint;
  abi: unknown[]; // ABI array
  events: string[]; // Event names to index
  label?: string; // Human-readable label
}

/**
 * Indexing job result
 */
export interface IndexingResult {
  contract: Address;
  chainId: number;
  startBlock: bigint;
  endBlock: bigint;
  eventsIndexed: number;
  timeTaken: number;
  errors?: string[];
}

/**
 * Marketplace event types (for domain-specific processing).
 * Note: viem decodes Solidity uint8/uint16/uint24/uint40/uint48 as JS `number`
 * while uint240/uint256 decode as `bigint`. `CreateListing` does NOT emit `seller`
 * in the ABI — the indexer resolves seller from the transaction sender (`tx.from`)
 * or on-chain `getListing(listingId).seller`.
 */
export interface ListingCreatedArgs {
  listingId: bigint | number;
  /** Optional: absent in real MarketplaceLib logs; supplied via tx.from / sellerOverride. */
  seller?: Address;
  listingType: number;
  initialAmount: bigint;
  totalAvailable: number;
  totalPerSale: number;
  startTime: bigint | number;
  endTime: bigint | number;
  extensionInterval: number;
  minIncrementBPS: number;
  erc20: Address;
  identityVerifier: Address;
  marketplaceBPS: number;
  referrerBPS: number;
}

export interface ListingTokenDetailsArgs {
  listingId: bigint | number;
  id: bigint; // tokenId
  address_: Address; // tokenAddress
  spec: number; // tokenSpec
  lazy: boolean;
}

export interface ListingFeesArgs {
  listingId: bigint | number;
  deliverBPS: number;
  deliverFixed: bigint;
}

export interface BidEventArgs {
  listingId: bigint | number;
  referrer: Address;
  bidder: Address;
  amount: bigint;
}

export interface PurchaseEventArgs {
  listingId: bigint | number;
  referrer: Address;
  buyer: Address;
  count: number;
  amount: bigint;
}

export interface OfferEventArgs {
  listingId: bigint | number;
  referrer: Address;
  offerrer: Address; // Note: typo in ABI
  amount: bigint;
}

export interface RescindOfferEventArgs {
  listingId: bigint | number;
  offerrer: Address; // Note: typo in ABI
  amount: bigint;
}

export interface AcceptOfferEventArgs {
  listingId: bigint | number;
  offerrer: Address; // Note: typo in ABI
  amount: bigint;
}

export interface ModifyListingArgs {
  listingId: bigint | number;
  initialAmount: bigint;
  startTime: bigint | number;
  endTime: bigint | number;
}

export interface CancelListingArgs {
  listingId: bigint | number;
  requestor?: Address;
  holdbackBPS?: number;
}

export interface FinalizeListingArgs {
  listingId: bigint | number;
}

export interface EscrowEventArgs {
  receiver: Address;
  erc20: Address;
  amount: bigint;
}
