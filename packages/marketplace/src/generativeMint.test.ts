import { describe, expect, it } from 'vitest';
import { buildGenerativeExtensionMintCalldata } from './generativeMint';

describe('buildGenerativeExtensionMintCalldata', () => {
  it('encodes extension mint with params blob', () => {
    const data = buildGenerativeExtensionMintCalldata(
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      'ar://meta',
      '0x0102',
    );
    expect(data.startsWith('0x')).toBe(true);
    expect(data.length).toBeGreaterThan(10);
  });
});