import { contentHash, failAfterPayment, markConfirmed, markMediaUploaded, markMetadataUploaded, markPaid, mintEnabled, newJob, quoteUpload, x402PaymentRequired } from './jobs';
import { pinnedMediaForMint } from './pin';
import { isMockPaymentHeader } from './paymentPolicy';
import { METADATA_ALLOWANCE_BYTES } from './quote';
import { quoteTurboBundle, quoteTurboUploadCost, type UploadCostSource } from './turboCost';
import {
  BASE_ETH_TOKEN,
  isMockBaseEthPayment,
  quoteTurboEthBundle,
  submitTurboFundTransaction,
  type TurboEthPriceClient,
} from './turboNative';
import { createMockFacilitator, requirementFromQuote, usdcEip712Domain } from './x402';
import { createSimulatedArweave, metadataObject } from './arweave';
import { createMemoryMediaStore, type MediaStore } from './store';
import type { ArweaveAdapter, Facilitator, FileQuoteInput, NativePaymentQuote, UploadJob, UploadPaymentMode, UploadQuote } from './types';

type MediaRequest = {
  method: string;
  pathname: string;
  headers: Record<string, string | undefined>;
  body: unknown;
  payer?: string;
};

type MediaResponse = { status: number; body: unknown };

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

function json(status: number, body: unknown): MediaResponse {
  return { status, body };
}

function record(body: unknown) {
  return body && typeof body === 'object' ? body as Record<string, unknown> : {};
}

function isZeroAddress(value: string) {
  return value.toLowerCase() === ZERO_ADDRESS;
}

function paymentHeaderFrom(req: MediaRequest, body: Record<string, unknown>) {
  const header = req.headers['payment-signature'] ?? req.headers['x-payment'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  if (typeof body.paymentHeader === 'string') return body.paymentHeader.trim();
  return '';
}

function sameFiles(left: FileQuoteInput[], right: FileQuoteInput[]) {
  if (left.length !== right.length) return false;
  return left.every((file, index) => {
    const other = right[index];
    if (!other) return false;
    return file.name === other.name
      && file.mimeType === other.mimeType
      && file.size === other.size
      && file.sha256 === other.sha256;
  });
}

function isFileQuote(value: unknown): value is FileQuoteInput {
  if (!value || typeof value !== 'object') return false;
  const file = value as Partial<FileQuoteInput>;
  return typeof file.name === 'string'
    && typeof file.mimeType === 'string'
    && typeof file.size === 'number'
    && Number.isInteger(file.size)
    && file.size > 0
    && typeof file.sha256 === 'string'
    && file.sha256.length > 0;
}

function readNativePayment(value: unknown): NativePaymentQuote | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const native = value as Partial<NativePaymentQuote>;
  if (native.token !== 'base-eth') return undefined;
  if (native.network !== 'eip155:8453') return undefined;
  if (typeof native.tokenAmount !== 'string' || !/^[0-9]+$/.test(native.tokenAmount)) return undefined;
  if (typeof native.tokenDisplay !== 'string') return undefined;
  if (typeof native.depositAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(native.depositAddress)) return undefined;
  if (typeof native.creditDestination !== 'string' || !native.creditDestination) return undefined;
  return native as NativePaymentQuote;
}

function readQuote(value: unknown): UploadQuote | null {
  if (!value || typeof value !== 'object') return null;
  const quote = value as Partial<UploadQuote>;
  if (typeof quote.idempotencyKey !== 'string' || !quote.idempotencyKey) return null;
  if (!Array.isArray(quote.files) || quote.files.length === 0 || !quote.files.every(isFileQuote)) return null;
  if (typeof quote.usdcAmount !== 'string' || !/^[0-9]+$/.test(quote.usdcAmount)) return null;
  if (typeof quote.payTo !== 'string' || typeof quote.network !== 'string' || typeof quote.asset !== 'string') return null;
  if (typeof quote.expiresAt !== 'string') return null;
  const nativePayment = readNativePayment(quote.nativePayment);
  const paymentModes = Array.isArray(quote.paymentModes)
    ? quote.paymentModes.filter((mode): mode is UploadPaymentMode => mode === 'usdc' || mode === 'base-eth')
    : nativePayment ? (['base-eth', 'usdc'] as UploadPaymentMode[]) : (['usdc'] as UploadPaymentMode[]);
  return {
    ...(quote as UploadQuote),
    paymentModes,
    ...(nativePayment ? { nativePayment } : {}),
  };
}

export function createMediaRouter(options: {
  store?: MediaStore;
  facilitator?: Facilitator;
  arweave?: ArweaveAdapter;
  payTo: string;
  allowMockPayment?: boolean;
  network?: string;
  asset?: string;
  costSource?: UploadCostSource;
  usdcName?: string;
  usdcVersion?: string;
  /** Platform Turbo wallet that receives artist-funded Base ETH credits. */
  creditDestination?: string | null;
  ethPriceClient?: TurboEthPriceClient;
}) {
  const store = options.store ?? createMemoryMediaStore();
  const facilitator = options.facilitator ?? createMockFacilitator();
  const arweave = options.arweave ?? createSimulatedArweave();
  const allowMock = options.allowMockPayment === true;
  const price = options.costSource ?? quoteTurboUploadCost;
  const creditDestination = options.creditDestination?.trim() || null;
  const quotes = new Map<string, UploadQuote>();
  const domainFor = (asset: string) => usdcEip712Domain(asset, { name: options.usdcName, version: options.usdcVersion });

  async function buildQuote(files: FileQuoteInput[], idempotencyKey?: string) {
    const fileBytes = files.reduce((sum, file) => sum + file.size, 0);
    const cost = await quoteTurboBundle(fileBytes, price);
    const draft = quoteUpload({
      files,
      payTo: options.payTo,
      cost,
      network: options.network,
      asset: options.asset,
      idempotencyKey,
      metadataAllowanceBytes: METADATA_ALLOWANCE_BYTES,
    });
    if (!creditDestination) return draft;
    try {
      const nativePayment = await quoteTurboEthBundle(
        fileBytes,
        METADATA_ALLOWANCE_BYTES,
        draft.safetyMarginBps,
        creditDestination,
        options.ethPriceClient,
      );
      return quoteUpload({
        files,
        payTo: options.payTo,
        cost,
        network: options.network,
        asset: options.asset,
        idempotencyKey: draft.idempotencyKey,
        metadataAllowanceBytes: METADATA_ALLOWANCE_BYTES,
        safetyMarginBps: draft.safetyMarginBps,
        nativePayment,
        paymentModes: ['base-eth', 'usdc'],
      });
    } catch {
      // ETH pricing is best-effort; USDC x402 still works when Turbo ETH quotes fail.
      return draft;
    }
  }

  function clientQuoteCovers(submitted: UploadQuote, fresh: UploadQuote) {
    if (submitted.payTo.toLowerCase() !== options.payTo.toLowerCase()) return 'Quote recipient does not match this studio';
    if (submitted.network !== fresh.network || submitted.asset.toLowerCase() !== fresh.asset.toLowerCase()) {
      return 'Quote network does not match this studio';
    }
    if (!sameFiles(submitted.files, fresh.files)) return 'Quote files do not match';
    const expires = Date.parse(submitted.expiresAt);
    if (!Number.isFinite(expires) || expires <= Date.now()) return 'Quote expired';
    if (expires > Date.now() + 16 * 60 * 1000) return 'Quote expiry is too far in the future';
    if (BigInt(submitted.usdcAmount) < BigInt(fresh.usdcAmount)) return 'Quote does not cover the current Turbo price';
    if (fresh.nativePayment) {
      if (!submitted.nativePayment) return 'Quote is missing Base ETH payment details';
      if (submitted.nativePayment.creditDestination !== fresh.nativePayment.creditDestination) {
        return 'Quote credit destination does not match this studio';
      }
      if (submitted.nativePayment.depositAddress.toLowerCase() !== fresh.nativePayment.depositAddress.toLowerCase()) {
        return 'Quote ETH deposit address does not match Turbo';
      }
      if (BigInt(submitted.nativePayment.tokenAmount) < BigInt(fresh.nativePayment.tokenAmount)) {
        return 'Quote does not cover the current Turbo ETH price';
      }
    }
    return null;
  }

  async function resolveQuote(idempotencyKey: string, body: Record<string, unknown>, existing: UploadJob | null): Promise<{ quote: UploadQuote } | { error: string; status?: number }> {
    const cached = quotes.get(idempotencyKey) ?? (existing?.quote.idempotencyKey === idempotencyKey ? existing.quote : undefined);
    if (cached) {
      if (Date.parse(cached.expiresAt) <= Date.now()) return { error: 'Quote expired' as const };
      return { quote: cached };
    }
    const submitted = readQuote(body.quote);
    if (!submitted || submitted.idempotencyKey !== idempotencyKey) return { error: 'Unknown or expired quote' as const };
    let fresh: UploadQuote;
    try {
      fresh = await buildQuote(submitted.files);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Turbo price quote failed';
      return { error: message, status: /turbo/i.test(message) ? 502 : 400 };
    }
    const mismatch = clientQuoteCovers(submitted, fresh);
    if (mismatch) return { error: mismatch };
    return { quote: submitted };
  }

  return {
    store,
    async handle(req: MediaRequest): Promise<MediaResponse> {
      const path = req.pathname.replace(/\/$/, '') || '/';
      const method = req.method.toUpperCase();
      const payer = req.payer?.toLowerCase();

      if (path === '/quote' && method === 'POST') {
        if (!allowMock && isZeroAddress(options.payTo) && !creditDestination) {
          return json(400, {
            error: 'CRYPTOART_MEDIA_PAY_TO or a Turbo credit destination is required when mock payment is disabled',
          });
        }
        const body = record(req.body);
        const files = (body.files as FileQuoteInput[] | undefined) ?? [];
        try {
          const quote = await buildQuote(files, body.idempotencyKey ? String(body.idempotencyKey) : undefined);
          quotes.set(quote.idempotencyKey, quote);
          if (payer) {
            const prior = await store.getByIdempotencyKey(quote.idempotencyKey);
            if (!prior) await store.save({ ...newJob(quote, payer), status: 'payment_required' });
          }
          return { status: 402, body: { quote, ...x402PaymentRequired(quote, domainFor(quote.asset)) } };
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Invalid quote';
          return json(/turbo/i.test(message) ? 502 : 400, { error: message });
        }
      }

      if (path === '/jobs' && method === 'POST') {
        if (!payer) return json(401, { error: 'Wallet session required' });
        const body = record(req.body);
        const idempotencyKey = String(body.idempotencyKey ?? '');
        if (!idempotencyKey) return json(400, { error: 'idempotencyKey is required' });
        const existing = await store.getByIdempotencyKey(idempotencyKey);
        if (existing?.payment) return json(200, { job: existing, replayed: true, pin: pinnedMediaForMint(existing) });
        const resolved = await resolveQuote(idempotencyKey, body, existing);
        if (!('quote' in resolved)) {
          return json(resolved.status ?? 400, { error: resolved.error });
        }
        const quote = resolved.quote;
        const paymentMode = body.paymentMode === 'base-eth' ? 'base-eth' as const : 'usdc' as const;

        if (paymentMode === 'base-eth') {
          if (!quote.nativePayment || !quote.paymentModes.includes('base-eth')) {
            return json(400, { error: 'Base ETH payment is not available for this quote' });
          }
          const fundTxId = typeof body.fundTxId === 'string' ? body.fundTxId.trim() : '';
          if (!fundTxId) {
            return json(402, {
              error: 'Base ETH fund transaction required',
              code: 'native_payment_required',
              quote,
              nativePayment: quote.nativePayment,
            });
          }
          if (isMockBaseEthPayment(fundTxId)) {
            if (!allowMock) {
              return json(403, { error: 'Mock payment is disabled', code: 'mock_payment_disabled' });
            }
            const base = existing ?? newJob(quote, payer);
            const job = markPaid({ ...base, payerAddress: payer, quote }, {
              network: quote.nativePayment.network,
              asset: BASE_ETH_TOKEN,
              amount: quote.nativePayment.tokenAmount,
              payer,
              payTo: quote.nativePayment.creditDestination,
              settlementTx: fundTxId,
              facilitator: 'mock',
              status: 'mock',
              mode: 'base-eth',
            });
            await store.save(job);
            return json(existing ? 200 : 201, { job, pin: pinnedMediaForMint(job) });
          }
          let funded: Awaited<ReturnType<typeof submitTurboFundTransaction>>;
          try {
            funded = await submitTurboFundTransaction(fundTxId, options.ethPriceClient);
          } catch (error) {
            return json(402, {
              error: error instanceof Error ? error.message : 'Could not verify Base ETH Turbo top-up',
              code: 'native_payment_invalid',
            });
          }
          if (funded.status === 'failed') {
            return json(402, { error: 'Turbo rejected the Base ETH top-up', code: 'native_payment_failed' });
          }
          if (
            funded.recipient
            && funded.recipient !== quote.nativePayment.creditDestination
          ) {
            return json(402, {
              error: 'Top-up credits did not land on this studio Turbo wallet',
              code: 'native_payment_wrong_destination',
            });
          }
          if (BigInt(funded.quantity || '0') > 0n
            && BigInt(funded.quantity) < BigInt(quote.nativePayment.tokenAmount)) {
            return json(402, {
              error: 'Top-up amount is below the quoted Base ETH price',
              code: 'native_payment_underpaid',
            });
          }
          if (funded.winc && BigInt(funded.winc) < BigInt(quote.arweaveWinston)) {
            return json(402, {
              error: 'Top-up credits are below the quoted Turbo storage cost',
              code: 'native_payment_underpaid',
            });
          }
          const base = existing ?? newJob(quote, payer);
          const job = markPaid({ ...base, payerAddress: payer, quote }, {
            network: quote.nativePayment.network,
            asset: BASE_ETH_TOKEN,
            amount: quote.nativePayment.tokenAmount,
            payer,
            payTo: quote.nativePayment.creditDestination,
            settlementTx: funded.id || fundTxId,
            facilitator: 'turbo',
            status: 'turbo-fund',
            mode: 'base-eth',
          });
          await store.save(job);
          return json(existing ? 200 : 201, { job, pin: pinnedMediaForMint(job) });
        }

        if (!allowMock && isZeroAddress(options.payTo)) {
          return json(400, { error: 'CRYPTOART_MEDIA_PAY_TO is required when mock payment is disabled' });
        }
        const paymentHeader = paymentHeaderFrom(req, body);
        const challenge = x402PaymentRequired(quote, domainFor(quote.asset));
        if (!paymentHeader) return json(402, challenge);
        if (isMockPaymentHeader(paymentHeader) && !allowMock) {
          return json(403, { ...challenge, error: 'Mock payment is disabled', code: 'mock_payment_disabled' });
        }
        if (!allowMock && facilitator.kind === 'mock') {
          return json(503, {
            error: 'A live x402 facilitator is required when mock payment is disabled',
            code: 'facilitator_not_configured',
          });
        }
        const requirement = requirementFromQuote(quote, domainFor(quote.asset));
        const verified = await facilitator.verify({ paymentHeader, requirement });
        if (!verified.valid) return json(402, { ...challenge, error: verified.error ?? 'Payment invalid' });
        const settled = await facilitator.settle({ paymentHeader, requirement });
        if (!settled.success) {
          return json(402, { ...challenge, error: settled.error ?? 'Settlement failed' });
        }
        const usedMock = isMockPaymentHeader(paymentHeader);
        const base = existing ?? newJob(quote, payer);
        const job = markPaid({ ...base, payerAddress: payer, quote }, {
          network: quote.network,
          asset: quote.asset,
          amount: quote.usdcAmount,
          payer,
          payTo: quote.payTo,
          settlementTx: settled.txHash,
          facilitator: usedMock ? 'mock' : 'http',
          status: usedMock ? 'mock' : 'settled',
          mode: 'usdc',
        });
        await store.save(job);
        return json(existing ? 200 : 201, { job, pin: pinnedMediaForMint(job) });
      }

      const jobMatch = /^\/jobs\/([^/]+)$/.exec(path);
      if (jobMatch && method === 'GET') {
        const job = await store.getById(jobMatch[1]!);
        if (!job) return json(404, { error: 'Job not found' });
        return json(200, { job, mintEnabled: mintEnabled(job), pin: pinnedMediaForMint(job) });
      }

      const uploadMedia = /^\/jobs\/([^/]+)\/media$/.exec(path);
      if (uploadMedia && method === 'POST') {
        const found = await requireJob(store, uploadMedia[1]!, payer);
        if (!found.ok) return found.response;
        const job = found.job;
        const body = record(req.body);
        let bytes: Uint8Array;
        try {
          bytes = decodeBytes(body.bytes);
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : 'Invalid media bytes' });
        }
        const sha256 = contentHash(bytes);
        const expected = job.quote.files[0];
        if (!expected || expected.sha256 !== sha256) return json(400, { error: 'File hash does not match the quote' });
        try {
          const uploading = { ...job, status: 'uploading_media' as const, updatedAt: new Date().toISOString() };
          await store.save(uploading);
          const uploaded = await arweave.upload({ bytes, mimeType: expected.mimeType, tags: { 'File-Hash': sha256 } });
          const next = markMediaUploaded(uploading, {
            id: uploaded.id,
            sha256,
            mimeType: expected.mimeType,
            size: expected.size,
            gateways: [],
          });
          await store.save(next);
          return json(200, { job: next, simulated: uploaded.simulated ?? false, pin: pinnedMediaForMint(next) });
        } catch (error) {
          const failed = failAfterPayment(job, error instanceof Error ? error.message : 'Media upload failed');
          await store.save(failed);
          return json(502, { error: failed.errorMessage, job: failed });
        }
      }

      const uploadMetadata = /^\/jobs\/([^/]+)\/metadata$/.exec(path);
      if (uploadMetadata && method === 'POST') {
        const found = await requireJob(store, uploadMetadata[1]!, payer);
        if (!found.ok) return found.response;
        const job = found.job;
        if (!job.media) return json(400, { error: 'Upload media before metadata' });
        const body = record(req.body);
        const attributes = Array.isArray(body.attributes)
          ? (body.attributes as Array<{ trait_type?: string; value?: string | number }>)
              .filter((attribute) => attribute && attribute.trait_type && attribute.value !== undefined && attribute.value !== '')
              .map((attribute) => ({ trait_type: String(attribute.trait_type), value: attribute.value as string | number }))
          : undefined;
        const metadata = metadataObject({
          name: String(body.name ?? job.quote.files[0]?.name ?? 'Artwork'),
          description: body.description ? String(body.description) : undefined,
          mimeType: job.media.mimeType,
          mediaId: job.media.id,
          sha256: job.media.sha256,
          animationUrl: body.animation_url || body.animationUrl ? String(body.animation_url ?? body.animationUrl) : undefined,
          attributes,
        });
        const bytes = new TextEncoder().encode(JSON.stringify(metadata));
        try {
          const uploaded = await arweave.upload({ bytes, mimeType: 'application/json', tags: { 'Content-Type': 'application/json' } });
          const next = markMetadataUploaded(job, {
            id: uploaded.id,
            sha256: contentHash(bytes),
            mimeType: 'application/json',
            size: bytes.byteLength,
            gateways: [],
          });
          await store.save(next);
          return json(200, { job: next, metadata, simulated: uploaded.simulated ?? false, pin: pinnedMediaForMint(next) });
        } catch (error) {
          const failed = failAfterPayment(job, error instanceof Error ? error.message : 'Metadata upload failed');
          await store.save(failed);
          return json(502, { error: failed.errorMessage, job: failed });
        }
      }

      const confirm = /^\/jobs\/([^/]+)\/confirm$/.exec(path);
      if (confirm && method === 'POST') {
        const found = await requireJob(store, confirm[1]!, payer);
        if (!found.ok) return found.response;
        const job = found.job;
        if (!job.media || !job.metadata) return json(400, { error: 'Media and metadata are required before confirmation' });
        const media = await arweave.retrieve(job.media.id);
        const metadata = await arweave.retrieve(job.metadata.id);
        const next = markConfirmed(job, {
          mediaOk: media.ok,
          metadataOk: metadata.ok,
          checkedAt: new Date().toISOString(),
        });
        if (next.media) next.media = { ...next.media, gateways: media.gateways };
        if (next.metadata) next.metadata = { ...next.metadata, gateways: metadata.gateways };
        await store.save(next);
        return json(200, { job: next, mintEnabled: mintEnabled(next), pin: pinnedMediaForMint(next) });
      }

      const simulate = /^\/jobs\/([^/]+)\/simulate-failure$/.exec(path);
      if (simulate && method === 'POST') {
        if (!allowMock) return json(404, { error: 'Not found' });
        const found = await requireJob(store, simulate[1]!, payer);
        if (!found.ok) return found.response;
        const job = found.job;
        const next = failAfterPayment(job, 'Simulated failure after payment');
        await store.save(next);
        return json(200, { job: next });
      }

      return json(404, { error: 'Not found' });
    },
  };
}

async function requireJob(store: MediaStore, id: string, payer?: string): Promise<{ ok: true; job: UploadJob } | { ok: false; response: MediaResponse }> {
  const job = await store.getById(id);
  if (!job) return { ok: false, response: json(404, { error: 'Job not found' }) };
  if (payer && job.payerAddress !== payer) return { ok: false, response: json(403, { error: 'Forbidden' }) };
  return { ok: true, job };
}

function decodeBytes(value: unknown) {
  if (typeof value !== 'string') throw new Error('bytes must be base64');
  return new Uint8Array(Buffer.from(value, 'base64'));
}

export type { UploadJob };
