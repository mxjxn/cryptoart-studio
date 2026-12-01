'use client';

import { Suspense, use, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { getAccount } from '@wagmi/core';
import {
  useSendTransaction,
  useWaitForTransactionReceipt,
  useSwitchChain,
  useSignMessage,
  useSignTypedData,
} from 'wagmi';
import { base, baseSepolia, mainnet } from 'wagmi/chains';
import {
  GENERATIVE_TEMPLATES,
  buildStudioPreviewHtml,
  type GenerativeTemplateId,
} from '@cryptoart/generative';
import { describeTxFailure, tokenIdFromMintLogs } from '@cryptoart/marketplace';
import {
  fetchMediaPinConfig,
  pinArtwork,
  pinBlockedReason,
  type MediaPinConfig,
} from '~/app/media/pinArtwork';
import { listingHandoffPath } from '~/components/listing/handoff';
import { wagmiConfig } from '~/components/providers/WagmiProvider';
import { Stepper } from '~/components/ui/Stepper';
import { useCollection, type Collection } from '~/hooks/useCollections';
import { useActiveWallet } from '~/hooks/useActiveWallet';
import { useStudioSession } from '~/hooks/useStudioSession';
import { isGenerativeParametersExtension } from '~/lib/generativeExtension';
import { txExplorerUrl } from '~/lib/txExplorer';
import { cn } from '~/lib/utils';

const STEPS = ['Author', 'Pin', 'Mint'];

const DEFAULT_TEMPLATE: GenerativeTemplateId = 'p5-starter';

export default function GenerativeMintPage({
  params,
}: {
  params: Promise<{ collectionId: string }>;
}) {
  return (
    <Suspense fallback={<p className="px-20 py-16 text-muted">Loading generative mint…</p>}>
      <GenerativeMintWizard params={params} />
    </Suspense>
  );
}

function GenerativeMintWizard({ params }: { params: Promise<{ collectionId: string }> }) {
  const { collectionId } = use(params);
  const { data: collection } = useCollection(collectionId);
  const { address, chainId, isConnected } = useActiveWallet();
  const { sendTransactionAsync, data: txHash } = useSendTransaction();
  const { data: receipt } = useWaitForTransactionReceipt({ hash: txHash });
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();
  const { session, verify } = useStudioSession();

  const [currentStep, setCurrentStep] = useState(1);
  const [templateId, setTemplateId] = useState<GenerativeTemplateId>(DEFAULT_TEMPLATE);
  const [source, setSource] = useState(() => GENERATIVE_TEMPLATES[0].html);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [hue, setHue] = useState(210);
  const [speed, setSpeed] = useState(1);
  const [previewSeed, setPreviewSeed] = useState('0xgenerative-preview');

  const [mediaConfig, setMediaConfig] = useState<MediaPinConfig | null>(null);
  const [mintBusy, setMintBusy] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [metadataUri, setMetadataUri] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [pinLog, setPinLog] = useState<string[]>([]);

  const generativeExtension = useMemo(
    () => pickExtension(collection),
    [collection],
  );

  const previewDoc = useMemo(
    () =>
      buildStudioPreviewHtml(source, {
        seed: previewSeed,
        tokenId: 1,
        params: { hue, speed },
      }),
    [hue, previewSeed, source, speed],
  );

  const loadTemplate = useCallback((id: GenerativeTemplateId) => {
    const next = GENERATIVE_TEMPLATES.find((t) => t.id === id);
    if (!next) return;
    setTemplateId(id);
    setSource(next.html);
  }, []);

  useEffect(() => {
    let cancel = false;
    fetchMediaPinConfig()
      .then((config) => {
        if (!cancel) setMediaConfig(config);
      })
      .catch(() => {
        if (!cancel) setMediaConfig(null);
      });
    return () => {
      cancel = true;
    };
  }, []);

  async function ensureSession() {
    if (!address || session.data?.address) return;
    await verify.mutateAsync({
      address,
      chainId: chainId ?? 84532,
      sign: (message) => signMessageAsync({ message }),
    });
  }

  async function htmlFileForPin(): Promise<File> {
    const html = buildStudioPreviewHtml(source, {
      seed: previewSeed,
      tokenId: 1,
      params: { hue, speed },
    });
    const blob = new Blob([html], { type: 'text/html' });
    const safeName = (name.trim() || 'generative').replace(/[^\w.-]+/g, '-');
    return new File([blob], `${safeName}.html`, { type: 'text/html' });
  }

  async function pinGenerativeHtml(): Promise<string> {
    if (!address) throw new Error('Connect wallet');
    const blocked = pinBlockedReason(mediaConfig);
    if (blocked) throw new Error(blocked);
    await ensureSession();
    const config = await fetchMediaPinConfig();
    setMediaConfig(config);
    const file = await htmlFileForPin();
    setPinLog([]);
    const result = await pinArtwork({
      file,
      title: name.trim() || 'Generative HTML',
      description,
      attributes: [
        { trait_type: 'Template', value: templateId },
        { trait_type: 'Hue', value: String(hue) },
      ],
      address,
      chainId: () => getAccount(wagmiConfig).chainId,
      config,
      signTypedData: (args) => signTypedDataAsync(args),
      switchChain: (nextChainId) => switchChainAsync({ chainId: nextChainId }),
      onNote: (message) => setPinLog((current) => [...current, message]),
    });
    setJobId(result.jobId);
    if (!result.metadataUri) throw new Error('Pin finished without metadata URI');
    setMetadataUri(result.metadataUri);
    return result.metadataUri;
  }

  async function handleMint() {
    if (!address || !collection) return;
    setMintBusy(true);
    setMintError(null);
    try {
      const uri = metadataUri ?? (await pinGenerativeHtml());
      const collectionChainId = collection.chainId;
      const walletChainId = getAccount(wagmiConfig).chainId;
      if (
        walletChainId !== collectionChainId &&
        (collectionChainId === base.id ||
          collectionChainId === baseSepolia.id ||
          collectionChainId === mainnet.id)
      ) {
        await switchChainAsync({ chainId: collectionChainId });
      }

      const res = await fetch(`/api/collections/${collectionId}/mint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          to: address,
          metadataUri: uri,
          uploadJobId: jobId,
          mintMode: 'generative',
          extensionAddress: generativeExtension?.extensionAddress,
          generativeParams: { hue, speed },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to prepare generative mint');

      await sendTransactionAsync({
        to: data.txRequest.to as `0x${string}`,
        data: data.txRequest.data as `0x${string}`,
      });
    } catch (error) {
      const described = describeTxFailure(error instanceof Error ? error.message : 'Mint failed');
      setMintError(described.message);
      setMintBusy(false);
    }
  }

  useEffect(() => {
    if (!receipt) return;
    if (receipt.status === 'success') setMintBusy(false);
    else {
      setMintError('The mint transaction reverted.');
      setMintBusy(false);
    }
  }, [receipt]);

  const mintedTokenId = receipt?.status === 'success' ? tokenIdFromMintLogs(receipt.logs) : null;
  const listHref = listingHandoffPath(collectionId, {
    tokenId: mintedTokenId,
    metadataUri,
    mintTxHash: txHash,
    quantity: null,
  });

  if (!isConnected) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <h2 className="text-2xl font-bold">Connect your wallet</h2>
        <p className="mt-2 text-muted">Parametric generative mint requires a connected wallet.</p>
      </div>
    );
  }

  if (!collection) {
    return <p className="px-20 py-16 text-muted">Loading collection…</p>;
  }

  const is721 = (collection.tokenStandard ?? 'erc721') === 'erc721';
  const hasExtension = Boolean(generativeExtension);
  const pinBlocked = pinBlockedReason(mediaConfig);

  return (
    <div className="flex min-h-[calc(100vh-122px)] flex-col">
      <div className="border-b border-border">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between px-20 py-4">
          <Stepper steps={STEPS} currentStep={currentStep} />
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1280px] px-20 pt-8">
        <nav className="flex items-center gap-1.5 text-sm text-muted">
          <Link href={`/collections/${collectionId}`} className="hover:text-foreground">
            {collection.name}
          </Link>
          <span>›</span>
          <span className="text-foreground">Parametric generative mint</span>
        </nav>
      </div>

      <div className="mx-auto w-full max-w-[1280px] flex-1 px-20 py-10">
        {!is721 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            GenerativeParametersExtension minting is ERC-721 only.
          </p>
        )}
        {!hasExtension && (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Register a deployed <code className="font-mono">GenerativeParametersExtension</code> on the{' '}
            <Link href={`/collections/${collectionId}`} className="underline">
              collection settings
            </Link>{' '}
            tab before minting.
          </p>
        )}

        {currentStep === 1 && (
          <AuthorStep
            templateId={templateId}
            onTemplate={loadTemplate}
            source={source}
            onSource={setSource}
            name={name}
            onName={setName}
            description={description}
            onDescription={setDescription}
            hue={hue}
            onHue={setHue}
            speed={speed}
            onSpeed={setSpeed}
            previewSeed={previewSeed}
            onPreviewSeed={setPreviewSeed}
            previewDoc={previewDoc}
          />
        )}

        {currentStep === 2 && (
          <div className="flex flex-col gap-4 max-w-xl">
            <h2 className="text-3xl font-bold">Pin HTML on Arweave</h2>
            <p className="text-muted">
              The mint step pays for pin + on-chain mint. Metadata uses <code>html/generative</code> when the file is
              HTML.
            </p>
            {pinBlocked && <p className="text-sm text-error">{pinBlocked}</p>}
            {metadataUri && (
              <p className="text-sm">
                Ready: <span className="font-mono text-xs">{metadataUri}</span>
              </p>
            )}
            {pinLog.length > 0 && (
              <ul className="text-xs text-muted">
                {pinLog.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <button
              type="button"
              className="studio-btn w-fit disabled:opacity-40"
              disabled={Boolean(pinBlocked) || mintBusy}
              onClick={() => void pinGenerativeHtml().catch((e) => setMintError(String(e)))}
            >
              {metadataUri ? 'Re-pin artwork' : 'Pay & pin now'}
            </button>
          </div>
        )}

        {currentStep === 3 && (
          <div className="flex flex-col gap-6 max-w-xl">
            <h2 className="text-3xl font-bold">Mint via extension</h2>
            <p className="text-muted">
              Mints through{' '}
              <code className="font-mono text-xs">{generativeExtension?.extensionAddress ?? '—'}</code> with an on-chain
              params blob (<code className="font-mono text-xs">artist.hue</code>,{' '}
              <code className="font-mono text-xs">artist.speed</code>).
            </p>
            <dl className="text-sm space-y-2">
              <div className="flex justify-between gap-4 border-b border-border pb-2">
                <dt className="text-muted">Metadata URI</dt>
                <dd className="truncate font-mono text-xs">{metadataUri ?? 'Pin on step 2 or at mint'}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border pb-2">
                <dt className="text-muted">Hue</dt>
                <dd>{hue}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-border pb-2">
                <dt className="text-muted">Speed</dt>
                <dd>{speed}</dd>
              </div>
            </dl>
            <button
              type="button"
              className="studio-btn w-fit disabled:opacity-40"
              disabled={!hasExtension || !is721 || mintBusy || receipt?.status === 'success'}
              onClick={() => void handleMint()}
            >
              {receipt?.status === 'success'
                ? 'Minted'
                : mintBusy
                  ? 'Confirm in wallet…'
                  : metadataUri
                    ? 'Mint with params'
                    : 'Pay, pin & mint'}
            </button>
            {mintError && <p className="text-sm text-error">{mintError}</p>}
            {txHash && (
              <p className="text-sm text-muted">
                Tx{' '}
                {txExplorerUrl(collection.chainId, txHash) ? (
                  <a className="underline" href={txExplorerUrl(collection.chainId, txHash)!} target="_blank" rel="noreferrer">
                    {txHash.slice(0, 10)}…
                  </a>
                ) : (
                  txHash
                )}
              </p>
            )}
            {receipt?.status === 'success' && (
              <div className="rounded-lg border border-border p-4 text-sm">
                <p>
                  Minted{mintedTokenId ? ` as token ${mintedTokenId}` : ''}. Seed and mint-index are recorded on the
                  extension.
                </p>
                <Link href={listHref} className="studio-btn mt-4 inline-flex">
                  List this token
                </Link>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between px-20 py-4">
          <button
            type="button"
            onClick={() => setCurrentStep((s) => Math.max(1, s - 1))}
            className={cn('text-[15px] text-muted hover:text-foreground', currentStep === 1 && 'invisible')}
          >
            ← Back
          </button>
          {currentStep < STEPS.length && (
            <button
              type="button"
              onClick={() => setCurrentStep((s) => Math.min(STEPS.length, s + 1))}
              disabled={currentStep === 1 && !name.trim()}
              className="studio-btn disabled:opacity-40"
            >
              Continue →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function pickExtension(collection: Collection | undefined) {
  if (!collection?.extensions?.length) return null;
  const marked = collection.extensions.find((row) => isGenerativeParametersExtension(row));
  if (marked) return marked;
  if (collection.extensions.length === 1 && collection.extensions[0]?.status === 'active') {
    return collection.extensions[0];
  }
  return null;
}

function AuthorStep(props: {
  templateId: GenerativeTemplateId;
  onTemplate: (id: GenerativeTemplateId) => void;
  source: string;
  onSource: (value: string) => void;
  name: string;
  onName: (value: string) => void;
  description: string;
  onDescription: (value: string) => void;
  hue: number;
  onHue: (value: number) => void;
  speed: number;
  onSpeed: (value: number) => void;
  previewSeed: string;
  onPreviewSeed: (value: string) => void;
  previewDoc: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[280px_1fr]">
      <aside className="flex flex-col gap-3">
        <p className="text-sm font-semibold">Templates</p>
        {GENERATIVE_TEMPLATES.map((t) => (
          <button
            key={t.id}
            type="button"
            className={cn(
              'rounded-lg border px-4 py-3 text-left text-sm',
              t.id === props.templateId ? 'border-foreground bg-neutral-50' : 'border-border',
            )}
            onClick={() => props.onTemplate(t.id)}
          >
            <span className="font-medium">{t.title}</span>
          </button>
        ))}
        <label className="mt-4 block text-sm font-medium">
          Token name
          <input className="studio-input mt-1" value={props.name} onChange={(e) => props.onName(e.target.value)} />
        </label>
        <label className="block text-sm font-medium">
          param.hue
          <input
            type="number"
            className="studio-input mt-1"
            value={props.hue}
            onChange={(e) => props.onHue(Number(e.target.value))}
          />
        </label>
        <label className="block text-sm font-medium">
          param.speed
          <input
            type="number"
            step="0.1"
            className="studio-input mt-1"
            value={props.speed}
            onChange={(e) => props.onSpeed(Number(e.target.value))}
          />
        </label>
        <label className="block text-sm font-medium">
          Preview seed
          <input
            className="studio-input mt-1 font-mono text-xs"
            value={props.previewSeed}
            onChange={(e) => props.onPreviewSeed(e.target.value)}
          />
        </label>
      </aside>
      <div className="flex flex-col gap-6">
        <div className="overflow-hidden rounded-lg border border-border bg-black">
          <iframe title="Generative preview" className="aspect-square w-full bg-black" srcDoc={props.previewDoc} />
        </div>
        <label className="block text-sm font-semibold">
          Description
          <textarea
            className="studio-textarea mt-2"
            rows={3}
            value={props.description}
            onChange={(e) => props.onDescription(e.target.value)}
          />
        </label>
        <textarea
          className="studio-textarea min-h-[200px] font-mono text-xs"
          value={props.source}
          onChange={(e) => props.onSource(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  );
}