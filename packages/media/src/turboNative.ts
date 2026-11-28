import { withSafetyMargin } from './quote';

export const BASE_ETH_TOKEN = 'base-eth' as const;
export const BASE_ETH_NETWORK = 'eip155:8453';
export const ETH_DECIMALS = 18;

export type TurboNativeToken = typeof BASE_ETH_TOKEN;

export type TurboEthPriceClient = {
  getTokenPriceForBytes(input: { byteCount: number }): Promise<{ tokenPrice: string; token: string }>;
  getTurboCryptoWallets(): Promise<Partial<Record<string, string>>>;
  submitFundTransaction(input: { txId: string }): Promise<{
    id: string;
    quantity: string;
    owner: string;
    winc: string;
    token: string;
    status: 'pending' | 'confirmed' | 'failed';
    recipient?: string;
  }>;
};

export type NativePaymentQuote = {
  token: TurboNativeToken;
  network: typeof BASE_ETH_NETWORK;
  /** Wei the artist must send (after safety margin). */
  tokenAmount: string;
  tokenDisplay: string;
  /** Turbo custody address that receives the ETH. */
  depositAddress: string;
  /** Platform Turbo wallet that receives the credits. */
  creditDestination: string;
};

async function defaultEthClient(): Promise<TurboEthPriceClient> {
  const loaded = await import('@ardrive/turbo-sdk').catch(() => null) as {
    TurboFactory?: {
      unauthenticated: (input?: { token?: string }) => TurboEthPriceClient;
    };
  } | null;
  if (!loaded?.TurboFactory) throw new Error('Turbo ETH quote failed: install @ardrive/turbo-sdk');
  return loaded.TurboFactory.unauthenticated({ token: BASE_ETH_TOKEN });
}

/** Parse Turbo's human ETH string (e.g. "0.000028") into wei. */
export function ethDecimalToWei(eth: string): bigint {
  const trimmed = eth.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('Turbo did not return a usable ETH price');
  const [whole = '0', frac = ''] = trimmed.split('.');
  const frac18 = `${frac}000000000000000000`.slice(0, ETH_DECIMALS);
  return BigInt(whole) * 10n ** BigInt(ETH_DECIMALS) + BigInt(frac18);
}

export function formatEth(wei: string): string {
  if (!/^[0-9]+$/.test(wei)) throw new Error('ETH amount must be an integer wei value');
  const value = BigInt(wei);
  const whole = value / 10n ** BigInt(ETH_DECIMALS);
  const frac = (value % 10n ** BigInt(ETH_DECIMALS)).toString().padStart(ETH_DECIMALS, '0').replace(/0+$/, '');
  return frac.length > 0 ? `${whole.toString()}.${frac}` : `${whole.toString()}.0`;
}

export function weiWithSafetyMargin(wei: bigint, safetyMarginBps: number): bigint {
  return withSafetyMargin(wei, safetyMarginBps);
}

/**
 * Live Base ETH price for artwork bytes + metadata allowance, from Turbo
 * `getTokenPriceForBytes` with token `base-eth`.
 */
export async function quoteTurboEthBundle(
  fileBytes: number,
  metadataAllowanceBytes: number,
  safetyMarginBps: number,
  creditDestination: string,
  client?: TurboEthPriceClient,
): Promise<NativePaymentQuote> {
  if (!Number.isInteger(fileBytes) || fileBytes <= 0) throw new Error('Byte count must be a positive integer');
  if (!creditDestination.trim()) throw new Error('Turbo credit destination is required for ETH payment');
  const turbo = client ?? await defaultEthClient();
  const [media, metadata, wallets] = await Promise.all([
    turbo.getTokenPriceForBytes({ byteCount: fileBytes }),
    turbo.getTokenPriceForBytes({ byteCount: metadataAllowanceBytes }),
    turbo.getTurboCryptoWallets(),
  ]);
  if (media.token !== BASE_ETH_TOKEN && media.token !== 'ethereum') {
    throw new Error(`Unexpected Turbo token price unit ${media.token}`);
  }
  const depositAddress = wallets[BASE_ETH_TOKEN] ?? wallets.ethereum;
  if (!depositAddress || !/^0x[a-fA-F0-9]{40}$/.test(depositAddress)) {
    throw new Error('Turbo did not return a Base ETH deposit address');
  }
  const rawWei = ethDecimalToWei(media.tokenPrice) + ethDecimalToWei(metadata.tokenPrice);
  const tokenAmount = weiWithSafetyMargin(rawWei, safetyMarginBps).toString();
  return {
    token: BASE_ETH_TOKEN,
    network: BASE_ETH_NETWORK,
    tokenAmount,
    tokenDisplay: formatEth(tokenAmount),
    depositAddress,
    creditDestination,
  };
}

export async function submitTurboFundTransaction(
  txId: string,
  client?: TurboEthPriceClient,
) {
  const turbo = client ?? await defaultEthClient();
  return turbo.submitFundTransaction({ txId });
}

/** UTF-8 calldata Turbo expects so credits land on `creditDestination`. */
export function turboCreditDestinationData(creditDestination: string): `0x${string}` {
  const bytes = new TextEncoder().encode(`turboCreditDestinationAddress=${creditDestination}`);
  let hex = '0x';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex as `0x${string}`;
}

export function isMockBaseEthPayment(fundTxId: string) {
  return fundTxId.trim().toLowerCase() === 'mock:base-eth';
}
