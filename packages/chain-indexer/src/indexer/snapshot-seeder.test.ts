import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import {
  inferSnapshotStatus,
  mapContractListingToRow,
  type OnChainListingStruct,
} from './snapshot-seeder';

const ZERO = '0x0000000000000000000000000000000000000000' as Address;

function baseStruct(overrides?: Partial<OnChainListingStruct>): OnChainListingStruct {
  return {
    id: 1n,
    seller: '0x9F8679C8F662fdF09654FE73BD3702eDeeD1B9f3' as Address,
    finalized: false,
    totalSold: 0,
    marketplaceBPS: 500,
    referrerBPS: 0,
    details: {
      initialAmount: 50000000000000000n,
      type_: 1,
      totalAvailable: 1,
      totalPerSale: 1,
      extensionInterval: 900,
      minIncrementBPS: 500,
      erc20: ZERO,
      identityVerifier: ZERO,
      startTime: 0,
      endTime: 86400,
    },
    token: {
      id: 1n,
      address_: '0x28c78959c3825f1c5dA43a0a33B4AE36C7E736cf' as Address,
      spec: 1,
      lazy: false,
    },
    fees: {
      deliverBPS: 0,
      deliverFixed: 0n,
    },
    bid: {
      amount: 0n,
      bidder: ZERO,
      delivered: false,
      settled: false,
      refunded: false,
      timestamp: 0,
      referrer: ZERO,
    },
    ...overrides,
  };
}

describe('snapshot-seeder', () => {
  describe('inferSnapshotStatus', () => {
    it('returns ACTIVE when not finalized', () => {
      expect(inferSnapshotStatus(baseStruct({ finalized: false }))).toBe('ACTIVE');
    });

    it('returns CANCELLED when finalized with zero sales, zero bid, and endTime <= startTime', () => {
      const cancelled = baseStruct({
        finalized: true,
        totalSold: 0,
        details: {
          ...baseStruct().details,
          startTime: 1764685145,
          endTime: 1764685145,
        },
      });
      expect(inferSnapshotStatus(cancelled)).toBe('CANCELLED');
    });

    it('returns FINALIZED when finalized with winning bid or sales', () => {
      const sold = baseStruct({
        finalized: true,
        totalSold: 1,
        bid: {
          ...baseStruct().bid,
          amount: 30000000000000000n,
          bidder: '0x4a90F5A9401158a70F5F307aa13fF0B0E62c7B51' as Address,
          timestamp: 1777992231,
        },
      });
      expect(inferSnapshotStatus(sold)).toBe('FINALIZED');
    });
  });

  describe('mapContractListingToRow', () => {
    it('maps active auction with a highest bid into listing + synthetic snapshot bid', () => {
      const raw = baseStruct({
        finalized: true,
        totalSold: 1,
        details: {
          ...baseStruct().details,
          startTime: 1777896300,
          endTime: 1777992300,
        },
        bid: {
          amount: 30000000000000000n,
          bidder: '0x4a90F5A9401158a70F5F307aa13fF0B0E62c7B51' as Address,
          delivered: true,
          settled: true,
          refunded: false,
          timestamp: 1777992231,
          referrer: ZERO,
        },
      });

      const { listingRow, highestBidRow } = mapContractListingToRow(
        8453,
        '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9' as Address,
        134,
        raw,
        63489000n,
        new Date('2026-11-28T00:00:00Z')
      );

      expect(listingRow.listingId).toBe('134');
      expect(listingRow.status).toBe('FINALIZED');
      expect(listingRow.finalized).toBe(1);
      expect(listingRow.hasBid).toBe(1);
      expect(listingRow.seller).toBe('0x9f8679c8f662fdf09654fe73bd3702edeed1b9f3');
      expect(listingRow.createdAtBlock).toBe(0n);
      expect(highestBidRow).not.toBeNull();
      expect(highestBidRow?.transactionHash).toBe('snapshot:8453:134');
      expect(highestBidRow?.amount).toBe('30000000000000000');
      expect(highestBidRow?.bidder).toBe('0x4a90f5a9401158a70f5f307aa13ff0b0e62c7b51');
      expect(highestBidRow?.referrer).toBeNull();
    });

    it('omits highestBidRow when no bid is present', () => {
      const { listingRow, highestBidRow } = mapContractListingToRow(
        1,
        '0x3CEE515879FFe4620a1F8aC9bf09B97e858815Ef' as Address,
        7,
        baseStruct(),
        26515000n
      );
      expect(listingRow.hasBid).toBe(0);
      expect(listingRow.status).toBe('ACTIVE');
      expect(highestBidRow).toBeNull();
    });
  });
});
