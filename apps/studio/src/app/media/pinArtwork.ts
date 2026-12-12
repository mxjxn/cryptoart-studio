import type { X402Accepts } from '@cryptoart/media/client';
import { chainIdFromNetwork, signExactUsdcPayment } from './payForPin';

export type MediaPinConfig = {
  allowMockPayment: boolean;
  hasTurbo: boolean;
  hasFacilitator: boolean;
  network: string | null;
  uploadMode: 'turbo' | 'simulated' | 'unconfigured';
};

export type UploadQuote = {
  idempotencyKey: string;
  usdcAmount: string;
  usdcDisplay: string;
  usd: number;
  network: string;
  asset: string;
  payTo: string;
  expiresAt: string;
  safetyMarginBps: number;
  byteCount: number;
  metadataAllowanceBytes: number;
  costSource: string;
  arweaveWinston: string;
  files: Array<{ name: string; mimeType: string; size: number; sha256: string }>;
};

export type PinArtworkResult = {
  jobId: string;
  mintEnabled: boolean;
  metadataUri: string | null;
  mediaUri: string | null;
  simulated: boolean;
};

export type PinArtworkInput = {
  file: File;
  title: string;
  description?: string;
  attributes?: Array<{ trait_type: string; value: string }>;
  animationUrl?: string;
  address: `0x${string}`;
  /** Current wallet chain, or a getter so retries see a just-switched network. */
  chainId: number | undefined | (() => number | undefined);
  config: MediaPinConfig;
  signTypedData: Parameters<typeof signExactUsdcPayment>[0]['signTypedData'];
  switchChain: (chainId: number) => Promise<unknown>;
  onNote?: (message: string) => void;
};

export async function sha256Hex(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function networkLabel(network: string) {
  if (network === 'eip155:84532') return 'Base Sepolia';
  if (network === 'eip155:8453') return 'Base';
  if (network === 'eip155:1') return 'Ethereum';
  return network;
}

export async function fetchMediaPinConfig(): Promise<MediaPinConfig> {
  const response = await fetch('/api/media/config', { credentials: 'include' });
  const body = (await response.json()) as MediaPinConfig & { error?: string };
  if (!response.ok) throw new Error(body.error || 'Media config is unavailable');
  return body;
}

export function pinBlockedReason(config: MediaPinConfig | null): string | null {
  if (!config) return null;
  if (config.uploadMode === 'unconfigured') {
    return 'Permanent storage is not configured yet (missing Arweave Turbo wallet).';
  }
  if (config.allowMockPayment === false && config.hasFacilitator === false) {
    return 'Payment settlement is not configured yet (missing x402 facilitator).';
  }
  return null;
}

/** Quote → pay (x402 or mock) → media → metadata → gateway confirm. */
export async function pinArtwork(input: PinArtworkInput): Promise<PinArtworkResult> {
  const note = input.onNote ?? (() => undefined);
  if (input.config.uploadMode === 'unconfigured') {
    throw new Error('Permanent storage is not configured yet (missing Arweave Turbo wallet).');
  }
  if (input.config.allowMockPayment === false && input.config.hasFacilitator === false) {
    throw new Error('Payment settlement is not configured yet (missing x402 facilitator).');
  }

  const bytes = await input.file.arrayBuffer();
  const sha256 = await sha256Hex(bytes);
  const quoted = await fetch('/api/media/quote', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      files: [{
        name: input.file.name,
        mimeType: input.file.type || 'application/octet-stream',
        size: input.file.size,
        sha256,
      }],
    }),
  });
  const quoteBody = (await quoted.json()) as {
    quote?: UploadQuote;
    accepts?: X402Accepts[];
    error?: string;
  };
  if ((!quoted.ok && quoted.status !== 402) || !quoteBody.quote || !quoteBody.accepts?.[0]) {
    throw new Error(quoteBody.error || 'Could not get a storage quote');
  }
  const quote = quoteBody.quote;
  const requirement = quoteBody.accepts[0];
  note(`Quote ${quote.usdcDisplay} USDC on ${networkLabel(quote.network)}.`);

  let paymentHeader: string;
  if (input.config.allowMockPayment === true) {
    paymentHeader = 'mock:allow';
    note('Using test payment for this environment.');
  } else {
    const paymentChainId = chainIdFromNetwork(requirement.network);
    if (paymentChainId == null) throw new Error(`Unsupported payment network ${requirement.network}`);
    const readChainId = () =>
      typeof input.chainId === 'function' ? input.chainId() : input.chainId;
    if (readChainId() !== paymentChainId) {
      note(`Switching wallet to ${networkLabel(requirement.network)}.`);
      await input.switchChain(paymentChainId);
    }
    if (readChainId() !== paymentChainId) {
      throw new Error(
        `Wallet is still on the wrong network. Switch to ${networkLabel(requirement.network)} in the header, then try again.`,
      );
    }
    note(`Sign the USDC authorization for ${quote.usdcDisplay} USDC.`);
    paymentHeader = await signExactUsdcPayment({
      requirement,
      from: input.address,
      signTypedData: input.signTypedData,
    });
  }

  const paid = await fetch('/api/media/jobs', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
      'X-PAYMENT': paymentHeader,
      'PAYMENT-SIGNATURE': paymentHeader,
    },
    body: JSON.stringify({ idempotencyKey: quote.idempotencyKey, quote, paymentHeader }),
  });
  const paidBody = (await paid.json()) as {
    job?: { id: string; status: string };
    error?: string;
    code?: string;
  };
  if (!paid.ok || !paidBody.job) {
    if (paidBody.code === 'mock_payment_disabled') {
      throw new Error('Test payment is disabled. Sign the USDC authorization instead.');
    }
    throw new Error(paidBody.error || 'Payment failed');
  }
  note('Payment settled. Uploading artwork…');

  const media = await fetch(`/api/media/jobs/${paidBody.job.id}/media`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bytes: toBase64(bytes) }),
  });
  const mediaBody = (await media.json()) as {
    job?: { media?: { id: string } };
    error?: string;
    simulated?: boolean;
  };
  if (!media.ok || !mediaBody.job?.media) throw new Error(mediaBody.error || 'Artwork upload failed');
  note(mediaBody.simulated
    ? 'Artwork stored (test mode — not on Arweave yet).'
    : 'Artwork stored permanently.');

  const metadata = await fetch(`/api/media/jobs/${paidBody.job.id}/metadata`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: input.title || 'Untitled',
      description: input.description || undefined,
      animationUrl: input.animationUrl || undefined,
      attributes: input.attributes?.length ? input.attributes : undefined,
    }),
  });
  const metadataBody = (await metadata.json()) as {
    job?: { metadata?: { id: string } };
    error?: string;
  };
  if (!metadata.ok || !metadataBody.job?.metadata) {
    throw new Error(metadataBody.error || 'Metadata upload failed');
  }
  note('Metadata stored. Checking gateways…');

  const confirmed = await fetch(`/api/media/jobs/${paidBody.job.id}/confirm`, {
    method: 'POST',
    credentials: 'include',
  });
  const confirmedBody = (await confirmed.json()) as {
    mintEnabled?: boolean;
    job?: { status: string; errorMessage?: string; media?: { id: string }; metadata?: { id: string } };
    error?: string;
  };
  if (!confirmed.ok) {
    throw new Error(confirmedBody.error || confirmedBody.job?.errorMessage || 'Gateway confirmation failed');
  }
  if (!confirmedBody.mintEnabled) {
    throw new Error(confirmedBody.job?.errorMessage || 'Storage is not mint-ready yet. Try again in a moment.');
  }

  note('Ready to mint.');
  return {
    jobId: paidBody.job.id,
    mintEnabled: true,
    metadataUri: confirmedBody.job?.metadata?.id ? `ar://${confirmedBody.job.metadata.id}` : null,
    mediaUri: confirmedBody.job?.media?.id ? `ar://${confirmedBody.job.media.id}` : null,
    simulated: Boolean(mediaBody.simulated),
  };
}
