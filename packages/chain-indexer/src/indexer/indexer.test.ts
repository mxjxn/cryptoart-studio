import { describe, it, expect, vi } from 'vitest';
import type { Address } from 'viem';
import type { ContractConfig } from '../types/events';
import {
  computeBidTimingUpdate,
  processCreateListing,
  processCreateListingTokenDetails,
  processCreateListingFees,
} from './processors';
import { resolveMaxBlockRange } from './indexer';

function makeInsertMockTx() {
  const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = vi.fn().mockReturnValue({ values });
  return { tx: { insert }, insert, values, onConflictDoUpdate };
}

describe('Indexer', () => {
  describe('CreateListing processor (real ABI shape without seller)', () => {
    it('resolves seller from sellerOverride when CreateListing args omit seller', async () => {
      const { tx, insert, values, onConflictDoUpdate } = makeInsertMockTx();

      // Exact viem decoded shape for MarketplaceLib.CreateListing (uint40/uint48 -> number, no seller field)
      const args = {
        listingId: 134,
        listingType: 1,
        initialAmount: 30000000000000000n,
        totalAvailable: 1,
        totalPerSale: 1,
        startTime: 1777896300,
        endTime: 1777982700,
        extensionInterval: 900,
        minIncrementBPS: 500,
        erc20: '0x0000000000000000000000000000000000000000' as Address,
        identityVerifier: '0x0000000000000000000000000000000000000000' as Address,
        marketplaceBPS: 250,
        referrerBPS: 100,
      };

      await processCreateListing(
        tx as any,
        8453,
        args,
        45000000n,
        1777896300n,
        '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9',
        '0xAbCdEf0123456789012345678901234567890aBc'
      );

      expect(insert).toHaveBeenCalledOnce();
      expect(onConflictDoUpdate).toHaveBeenCalledOnce();

      const inserted = values.mock.calls[0]![0];
      expect(inserted.listingId).toBe('134');
      expect(inserted.seller).toBe('0xabcdef0123456789012345678901234567890abc');
      expect(inserted.marketplace).toBe('0x1cb0c1f72ba7547fc99c4b5333d8aba1ed6b31a9');
      expect(inserted.initialAmount).toBe('30000000000000000');
      expect(inserted.startTime).toBe(1777896300n);
      expect(inserted.endTime).toBe(1777982700n);
    });

    it('throws a descriptive error when both sellerOverride and args.seller are absent', async () => {
      const { tx } = makeInsertMockTx();
      const args = {
        listingId: 1,
        listingType: 2,
        initialAmount: 1000n,
        totalAvailable: 1,
        totalPerSale: 1,
        startTime: 0,
        endTime: 86400,
        extensionInterval: 0,
        minIncrementBPS: 500,
        erc20: '0x0000000000000000000000000000000000000000' as Address,
        identityVerifier: '0x0000000000000000000000000000000000000000' as Address,
        marketplaceBPS: 250,
        referrerBPS: 0,
      };

      await expect(
        processCreateListing(
          tx as any,
          8453,
          args,
          100000n,
          1700000000n,
          '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9'
        )
      ).rejects.toThrow(/missing seller/i);
    });

    it('upserts CreateListingTokenDetails and CreateListingFees regardless of event order', async () => {
      const tokenMock = makeInsertMockTx();
      await processCreateListingTokenDetails(
        tokenMock.tx as any,
        8453,
        {
          listingId: 42,
          id: 7n,
          address_: '0x1ef12a6Fd7b50fDd0C7dd3D0E144d58e743f9AB4' as Address,
          spec: 2,
          lazy: true,
        },
        50000000n,
        1780000000n,
        '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9'
      );
      expect(tokenMock.onConflictDoUpdate).toHaveBeenCalledOnce();
      const tokenVals = tokenMock.values.mock.calls[0]![0];
      expect(tokenVals.tokenAddress).toBe('0x1ef12a6fd7b50fdd0c7dd3d0e144d58e743f9ab4');
      expect(tokenVals.tokenId).toBe('7');
      expect(tokenVals.tokenSpec).toBe(2);
      expect(tokenVals.lazy).toBe(1);

      const feeMock = makeInsertMockTx();
      await processCreateListingFees(
        feeMock.tx as any,
        8453,
        {
          listingId: 42,
          deliverBPS: 150,
          deliverFixed: 1000000n,
        },
        50000000n,
        1780000000n,
        '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9'
      );
      expect(feeMock.onConflictDoUpdate).toHaveBeenCalledOnce();
      const feeVals = feeMock.values.mock.calls[0]![0];
      expect(feeVals.deliverBPS).toBe(150);
      expect(feeVals.deliverFixed).toBe('1000000');
    });
  });

  describe('computeBidTimingUpdate', () => {
    it('starts clock on first bid when startTime is 0', () => {
      const result = computeBidTimingUpdate({
        hasBid: 0,
        startTime: 0n,
        endTime: 86400n,
        extensionInterval: 900,
        bidTimestamp: 1700000000n,
      });
      expect(result).toEqual({
        startTime: 1700000000n,
        endTime: 1700086400n,
      });
    });

    it('extends endTime on anti-sniping bid within extensionInterval', () => {
      const result = computeBidTimingUpdate({
        hasBid: 1,
        startTime: 1700000000n,
        endTime: 1700086400n,
        extensionInterval: 900,
        bidTimestamp: 1700086331n, // 69s left (< 900s)
      });
      expect(result).toEqual({
        startTime: 1700000000n,
        endTime: 1700087231n, // bidTimestamp + 900
      });
    });

    it('leaves endTime unchanged when outside extensionInterval', () => {
      const result = computeBidTimingUpdate({
        hasBid: 1,
        startTime: 1700000000n,
        endTime: 1700086400n,
        extensionInterval: 900,
        bidTimestamp: 1700050000n,
      });
      expect(result).toEqual({
        startTime: 1700000000n,
        endTime: 1700086400n,
      });
    });

    it('does not revive an already-ended auction', () => {
      const result = computeBidTimingUpdate({
        hasBid: 1,
        startTime: 1700000000n,
        endTime: 1700086400n,
        extensionInterval: 900,
        bidTimestamp: 1700090000n,
      });
      expect(result).toEqual({
        startTime: 1700000000n,
        endTime: 1700086400n,
      });
    });
  });

  describe('resolveMaxBlockRange', () => {
    it('defaults to 2000 and respects override or env', () => {
      delete process.env.CHAIN_INDEXER_MAX_BLOCK_RANGE;
      expect(resolveMaxBlockRange()).toBe(2000);
      expect(resolveMaxBlockRange(10000)).toBe(10000);
      process.env.CHAIN_INDEXER_MAX_BLOCK_RANGE = '5000';
      expect(resolveMaxBlockRange()).toBe(5000);
      delete process.env.CHAIN_INDEXER_MAX_BLOCK_RANGE;
    });
  });

  describe('Block Range Chunking', () => {
    it('should calculate correct chunk ranges for large ranges', () => {
      const MAX_BLOCK_RANGE = 2000;
      const fromBlock = 1000n;
      const toBlock = 6000n;

      const chunks: Array<{ start: bigint; end: bigint }> = [];
      let currentBlock = fromBlock;

      while (currentBlock <= toBlock) {
        const chunkEnd = currentBlock + BigInt(MAX_BLOCK_RANGE) - 1n;
        const endBlock = chunkEnd < toBlock ? chunkEnd : toBlock;
        chunks.push({ start: currentBlock, end: endBlock });
        currentBlock = endBlock + 1n;
      }

      expect(chunks).toHaveLength(3);
      expect(chunks[0]).toEqual({ start: 1000n, end: 2999n });
      expect(chunks[1]).toEqual({ start: 3000n, end: 4999n });
      expect(chunks[2]).toEqual({ start: 5000n, end: 6000n });
    });
  });

  describe('Contract Configuration', () => {
    it('should validate contract config has required fields', () => {
      const config: ContractConfig = {
        chainId: 8453,
        address: '0x1Cb0c1F72Ba7547fC99c4b5333d8aBA1eD6b31A9' as Address,
        startBlock: 38886000n,
        abi: [],
        events: ['CreateListing'],
        label: 'Test Contract',
      };

      expect(config.chainId).toBeTypeOf('number');
      expect(config.address).toBeTypeOf('string');
      expect(config.startBlock).toBeTypeOf('bigint');
      expect(Array.isArray(config.abi)).toBe(true);
      expect(Array.isArray(config.events)).toBe(true);
    });
  });
});
