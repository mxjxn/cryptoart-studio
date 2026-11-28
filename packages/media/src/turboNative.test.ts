import { describe, expect, it } from 'vitest';
import {
  ethDecimalToWei,
  formatEth,
  isMockBaseEthPayment,
  quoteTurboEthBundle,
  turboCreditDestinationData,
  type TurboEthPriceClient,
} from './turboNative';

describe('turbo native ETH helpers', () => {
  it('converts Turbo ETH decimals to wei without float drift', () => {
    expect(ethDecimalToWei('0.000028008196392615').toString()).toBe('28008196392615');
    expect(ethDecimalToWei('1').toString()).toBe('1000000000000000000');
    expect(formatEth('28008196392615')).toBe('0.000028008196392615');
  });

  it('builds Turbo credit-destination calldata', () => {
    const data = turboCreditDestinationData('arweave-dest-address');
    expect(data.startsWith('0x')).toBe(true);
    const decoded = new TextDecoder().decode(
      Uint8Array.from(data.slice(2).match(/.{1,2}/g)!.map((byte) => parseInt(byte, 16))),
    );
    expect(decoded).toBe('turboCreditDestinationAddress=arweave-dest-address');
  });

  it('quotes Base ETH for media + metadata with a safety margin', async () => {
    const client: TurboEthPriceClient = {
      async getTokenPriceForBytes({ byteCount }) {
        return {
          tokenPrice: byteCount === 1000 ? '0.00002' : '0.000001',
          token: 'base-eth',
        };
      },
      async getTurboCryptoWallets() {
        return { 'base-eth': '0x6A0A10FFD285c971B841bee8892878c0d583Bf67' };
      },
      async submitFundTransaction() {
        throw new Error('unused');
      },
    };
    const quote = await quoteTurboEthBundle(1000, 8192, 500, 'studio-turbo-dest', client);
    expect(quote.token).toBe('base-eth');
    expect(quote.network).toBe('eip155:8453');
    expect(quote.depositAddress).toBe('0x6A0A10FFD285c971B841bee8892878c0d583Bf67');
    expect(quote.creditDestination).toBe('studio-turbo-dest');
    // 0.000021 ETH raw + 5% = 0.00002205 ETH
    expect(quote.tokenAmount).toBe(ethDecimalToWei('0.00002205').toString());
    expect(quote.tokenDisplay).toBe(formatEth(quote.tokenAmount));
  });

  it('recognizes mock Base ETH payment markers', () => {
    expect(isMockBaseEthPayment('mock:base-eth')).toBe(true);
    expect(isMockBaseEthPayment('0xabc')).toBe(false);
  });
});
