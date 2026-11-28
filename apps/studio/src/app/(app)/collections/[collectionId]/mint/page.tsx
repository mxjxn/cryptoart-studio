'use client';

import { Suspense, use, useState, useCallback, useEffect } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  useSendTransaction,
  useWaitForTransactionReceipt,
  useSwitchChain,
  useSignMessage,
  useSignTypedData,
} from 'wagmi';
import { base, baseSepolia, mainnet } from 'wagmi/chains';
import { describeTxFailure, tokenIdFromMintLogs } from '@cryptoart/marketplace';
import {
  fetchMediaPinConfig,
  networkLabel,
  pinArtwork,
  pinBlockedReason,
  type MediaPinConfig,
} from '~/app/media/pinArtwork';
import { usePinnedMedia } from '~/app/media/usePinnedMedia';
import { listingHandoffPath } from '~/components/listing/handoff';
import { Stepper } from '~/components/ui/Stepper';
import { DropZone } from '~/components/ui/DropZone';
import { useCollection } from '~/hooks/useCollections';
import { useActiveWallet } from '~/hooks/useActiveWallet';
import { useStudioSession } from '~/hooks/useStudioSession';
import { txExplorerUrl } from '~/lib/txExplorer';
import { cn } from '~/lib/utils';
import { mintTokenUri } from './tokenUri';

const STEPS = ['Upload', 'Metadata', 'Make permanent', 'Mint'];

interface Attribute {
  trait_type: string;
  value: string;
}

interface TokenMetadata {
  name: string;
  description: string;
  animationUrl: string;
  attributes: Attribute[];
}

export default function MintWizardPage({
  params,
}: {
  params: Promise<{ collectionId: string }>;
}) {
  return (
    <Suspense fallback={<p className="px-20 py-16 text-muted">Loading mint…</p>}>
      <MintWizard params={params} />
    </Suspense>
  );
}

function MintWizard({
  params,
}: {
  params: Promise<{ collectionId: string }>;
}) {
  const { collectionId } = use(params);
  const search = useSearchParams();
  const { data: collection } = useCollection(collectionId);
  const { address, chainId, isConnected } = useActiveWallet();
  const { sendTransactionAsync, data: txHash } = useSendTransaction();
  const { data: receipt } = useWaitForTransactionReceipt({ hash: txHash });
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();
  const { session, verify } = useStudioSession();

  const opensOnPin = Boolean(search.get('jobId')?.trim()) || Boolean(mintTokenUri({
    jobId: null,
    pin: null,
    devMetadataUri: search.get('metadataUri'),
  }));
  const [currentStep, setCurrentStep] = useState(opensOnPin ? 3 : 1);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<TokenMetadata>({
    name: '',
    description: '',
    animationUrl: '',
    attributes: [],
  });
  const [amount, setAmount] = useState(1);
  const [maxSupply, setMaxSupply] = useState(0);
  const [supplyMode, setSupplyMode] = useState<'open' | 'limited'>('open');
  const initialJobId = search.get('jobId')?.trim() || null;
  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [refreshKey, setRefreshKey] = useState(0);
  const pinned = usePinnedMedia(jobId, refreshKey);
  const devMetadataUri = search.get('metadataUri');
  const tokenUri = mintTokenUri({
    jobId,
    pin: pinned.pin,
    devMetadataUri,
  });
  const usingDevFallback = !jobId && Boolean(tokenUri);
  const [mintBusy, setMintBusy] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [mediaConfig, setMediaConfig] = useState<MediaPinConfig | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinLog, setPinLog] = useState<string[]>([]);
  const [showAdvancedJob, setShowAdvancedJob] = useState(Boolean(initialJobId));
  const [jobDraft, setJobDraft] = useState(initialJobId ?? '');

  const tokenStandard = (collection?.tokenStandard as string | undefined) ?? 'erc721';
  const is1155 = tokenStandard === 'erc1155';

  const handleFiles = useCallback((files: File[]) => {
    const f = files[0];
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
  }, []);

  const addAttribute = useCallback(() => {
    setMetadata((m) => ({
      ...m,
      attributes: [...m.attributes, { trait_type: '', value: '' }],
    }));
  }, []);

  const removeAttribute = useCallback((index: number) => {
    setMetadata((m) => ({
      ...m,
      attributes: m.attributes.filter((_, i) => i !== index),
    }));
  }, []);

  const updateAttribute = useCallback(
    (index: number, field: 'trait_type' | 'value', val: string) => {
      setMetadata((m) => ({
        ...m,
        attributes: m.attributes.map((a, i) => (i === index ? { ...a, [field]: val } : a)),
      }));
    },
    [],
  );

  const goNext = useCallback(() => {
    setCurrentStep((s) => Math.min(STEPS.length, s + 1));
  }, []);

  const goBack = useCallback(() => {
    setCurrentStep((s) => Math.max(1, s - 1));
  }, []);

  const canContinue = (() => {
    if (currentStep === 1) return Boolean(file) || Boolean(initialJobId) || usingDevFallback;
    if (currentStep === 2) {
      if (!metadata.name.trim() && !initialJobId && !usingDevFallback) return false;
      if (is1155 && amount < 1) return false;
      if (is1155 && supplyMode === 'limited' && maxSupply < amount) return false;
      return true;
    }
    if (currentStep === 3) return Boolean(tokenUri);
    return true;
  })();

  const collectionName = collection?.name ?? 'Collection';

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

  function loadJob() {
    const next = jobDraft.trim();
    setJobId(next || null);
    setRefreshKey((current) => current + 1);
  }

  async function ensureSession() {
    if (!address || session.data?.address) return;
    await verify.mutateAsync({
      address,
      chainId: chainId ?? 84532,
      sign: (message) => signMessageAsync({ message }),
    });
  }

  async function handleMakePermanent() {
    if (!address || !file) {
      setPinError('Choose an artwork file in the first step, then come back here.');
      return;
    }
    setPinBusy(true);
    setPinError(null);
    setPinLog([]);
    try {
      await ensureSession();
      const config = mediaConfig ?? await fetchMediaPinConfig();
      setMediaConfig(config);
      const blocked = pinBlockedReason(config);
      if (blocked) throw new Error(blocked);
      const result = await pinArtwork({
        file,
        title: metadata.name.trim() || file.name,
        description: metadata.description,
        attributes: metadata.attributes,
        animationUrl: metadata.animationUrl || undefined,
        address,
        chainId,
        config,
        signTypedData: (args) => signTypedDataAsync(args),
        switchChain: (nextChainId) => switchChainAsync({ chainId: nextChainId }),
        onNote: (message) => setPinLog((current) => [...current, message]),
      });
      setJobId(result.jobId);
      setRefreshKey((current) => current + 1);
      setCurrentStep(4);
    } catch (error) {
      setPinError(error instanceof Error ? error.message : 'Could not make the artwork permanent.');
    } finally {
      setPinBusy(false);
    }
  }

  async function handleMint() {
    if (!address || !tokenUri) return;
    setMintBusy(true);
    setMintError(null);
    try {
      const collectionChainId = typeof collection?.chainId === 'number' ? collection.chainId : null;
      if (
        collectionChainId &&
        chainId !== collectionChainId &&
        (collectionChainId === base.id || collectionChainId === baseSepolia.id || collectionChainId === mainnet.id)
      ) {
        await switchChainAsync({ chainId: collectionChainId });
      }
      const res = await fetch(`/api/collections/${collectionId}/mint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          to: address,
          metadataUri: tokenUri,
          uploadJobId: jobId,
          amount: is1155 ? amount : undefined,
          maxSupply: is1155 ? (supplyMode === 'open' ? 0 : maxSupply) : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to prepare mint');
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
    if (!receipt || receipt.status === 'success') return;
    setMintError('The mint transaction reverted.');
    setMintBusy(false);
  }, [receipt]);

  const mintedTokenId = receipt?.status === 'success' ? tokenIdFromMintLogs(receipt.logs) : null;
  const listHref = listingHandoffPath(collectionId, {
    tokenId: mintedTokenId,
    metadataUri: tokenUri,
    mintTxHash: txHash,
    quantity: is1155 ? String(amount) : null,
  });
  const shownPreview = preview ?? (pinned.pin?.gatewayUrl?.startsWith('https://') ? pinned.pin.gatewayUrl : null);

  if (!isConnected) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <h2 className="text-2xl font-bold">Connect your wallet</h2>
        <p className="mt-2 text-muted">You need a connected wallet to mint.</p>
      </div>
    );
  }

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
            {collectionName}
          </Link>
          <span>›</span>
          <span className="text-foreground">Mint</span>
        </nav>
      </div>

      <div className="mx-auto w-full max-w-[1280px] flex-1 px-20 py-10">
        {currentStep === 1 && <StepUpload file={file} preview={preview} onFiles={handleFiles} />}
        {currentStep === 2 && (
          <StepMetadata
            metadata={metadata}
            setMetadata={setMetadata}
            preview={shownPreview}
            fileName={file?.name}
            onAddAttribute={addAttribute}
            onRemoveAttribute={removeAttribute}
            onUpdateAttribute={updateAttribute}
            is1155={is1155}
            amount={amount}
            setAmount={setAmount}
            maxSupply={maxSupply}
            setMaxSupply={setMaxSupply}
            supplyMode={supplyMode}
            setSupplyMode={setSupplyMode}
          />
        )}
        {currentStep === 3 && (
          <StepPin
            preview={shownPreview}
            name={metadata.name}
            description={metadata.description}
            attributes={metadata.attributes}
            fileName={file?.name ?? null}
            fileSize={file?.size ?? null}
            mediaConfig={mediaConfig}
            pinBusy={pinBusy}
            pinError={pinError ?? pinned.error}
            pinLog={pinLog}
            onMakePermanent={() => void handleMakePermanent()}
            showAdvancedJob={showAdvancedJob}
            onToggleAdvanced={() => setShowAdvancedJob((value) => !value)}
            jobDraft={jobDraft}
            onJobDraft={setJobDraft}
            onLoadJob={loadJob}
            loading={pinned.loading}
            mintEnabled={pinned.pin?.mintEnabled === true || Boolean(tokenUri)}
            tokenUri={tokenUri}
            usingDevFallback={usingDevFallback}
            gatewayUrl={pinned.pin?.gatewayUrl ?? null}
          />
        )}
        {currentStep === 4 && (
          <StepMint
            metadataUri={tokenUri}
            usingDevFallback={usingDevFallback}
            preview={shownPreview}
            name={metadata.name}
            description={metadata.description}
            attributes={metadata.attributes}
            mintBusy={mintBusy}
            mintError={mintError}
            txHash={txHash}
            mintedTokenId={mintedTokenId}
            listHref={listHref}
            chainId={collection?.chainId ?? chainId ?? baseSepolia.id}
            receipt={receipt?.status === 'success'}
            onMint={() => void handleMint()}
            is1155={is1155}
            amount={amount}
            supplyMode={supplyMode}
            maxSupply={maxSupply}
          />
        )}
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between px-20 py-4">
          <button
            type="button"
            onClick={goBack}
            className={cn('text-[15px] text-muted hover:text-foreground', currentStep === 1 && 'invisible')}
          >
            ← Back
          </button>
          {currentStep < STEPS.length && (
            <button
              type="button"
              onClick={goNext}
              disabled={!canContinue}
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

function StepUpload({
  file,
  preview,
  onFiles,
}: {
  file: File | null;
  preview: string | null;
  onFiles: (files: File[]) => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-3xl font-bold">Upload artwork</h2>
        <p className="mt-3 text-muted">
          Pick the file you want to mint. Next you will name it, then pay once to store it permanently.
        </p>
      </div>
      <DropZone onFiles={onFiles} />
      {file && (
        <div className="flex items-center gap-4">
          {preview && (
            <img src={preview} alt="" className="size-16 rounded-lg object-cover" />
          )}
          <div>
            <p className="font-medium">{file.name}</p>
            <p className="text-sm text-muted">{(file.size / 1024).toFixed(1)} KB</p>
          </div>
        </div>
      )}
    </div>
  );
}

function StepMetadata({
  metadata,
  setMetadata,
  preview,
  fileName,
  onAddAttribute,
  onRemoveAttribute,
  onUpdateAttribute,
  is1155,
  amount,
  setAmount,
  maxSupply,
  setMaxSupply,
  supplyMode,
  setSupplyMode,
}: {
  metadata: TokenMetadata;
  setMetadata: React.Dispatch<React.SetStateAction<TokenMetadata>>;
  preview: string | null;
  fileName?: string;
  onAddAttribute: () => void;
  onRemoveAttribute: (index: number) => void;
  onUpdateAttribute: (index: number, field: 'trait_type' | 'value', val: string) => void;
  is1155: boolean;
  amount: number;
  setAmount: (n: number) => void;
  maxSupply: number;
  setMaxSupply: (n: number) => void;
  supplyMode: 'open' | 'limited';
  setSupplyMode: (m: 'open' | 'limited') => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-6">
        <div>
          <h2 className="text-3xl font-bold">Token metadata</h2>
          <p className="mt-3 text-muted">
            This becomes the on-chain metadata after you make the artwork permanent.
          </p>
        </div>
        <div>
          <label className="text-sm font-medium">Name</label>
          <input
            className="studio-input mt-2"
            value={metadata.name}
            onChange={(e) => setMetadata((m) => ({ ...m, name: e.target.value }))}
          />
        </div>
        <div>
          <label className="text-sm font-medium">Description</label>
          <textarea
            className="studio-textarea mt-2"
            rows={4}
            value={metadata.description}
            onChange={(e) => setMetadata((m) => ({ ...m, description: e.target.value }))}
          />
        </div>
        <div>
          <label className="text-sm font-medium">Animation URL (optional)</label>
          <input
            className="studio-input mt-2"
            value={metadata.animationUrl}
            onChange={(e) => setMetadata((m) => ({ ...m, animationUrl: e.target.value }))}
            placeholder="Leave blank unless you have a separate animation asset"
          />
        </div>
        {is1155 && (
          <div className="rounded-lg border border-border p-4">
            <p className="font-medium">Supply</p>
            <p className="mt-1 text-sm text-muted">Limited cap or open. Not numbered editions.</p>
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                className={cn(
                  'rounded-lg border px-4 py-2 text-sm',
                  supplyMode === 'open' ? 'border-foreground' : 'border-border',
                )}
                onClick={() => setSupplyMode('open')}
              >
                Open
              </button>
              <button
                type="button"
                className={cn(
                  'rounded-lg border px-4 py-2 text-sm',
                  supplyMode === 'limited' ? 'border-foreground' : 'border-border',
                )}
                onClick={() => setSupplyMode('limited')}
              >
                Limited
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Initial mint amount</label>
                <input
                  type="number"
                  min={1}
                  className="studio-input mt-2"
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value))}
                />
              </div>
              {supplyMode === 'limited' && (
                <div>
                  <label className="text-sm font-medium">Max supply</label>
                  <input
                    type="number"
                    min={amount}
                    className="studio-input mt-2"
                    value={maxSupply}
                    onChange={(e) => setMaxSupply(Number(e.target.value))}
                  />
                </div>
              )}
            </div>
          </div>
        )}
        <div>
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium">Attributes</label>
            <button type="button" className="text-sm text-muted hover:text-foreground" onClick={onAddAttribute}>
              + Add
            </button>
          </div>
          <div className="mt-3 flex flex-col gap-2">
            {metadata.attributes.map((attr, i) => (
              <div key={i} className="flex gap-2">
                <input
                  className="studio-input"
                  placeholder="trait_type"
                  value={attr.trait_type}
                  onChange={(e) => onUpdateAttribute(i, 'trait_type', e.target.value)}
                />
                <input
                  className="studio-input"
                  placeholder="value"
                  value={attr.value}
                  onChange={(e) => onUpdateAttribute(i, 'value', e.target.value)}
                />
                <button type="button" className="text-sm text-muted" onClick={() => onRemoveAttribute(i)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <PreviewCard
        preview={preview}
        name={metadata.name}
        description={metadata.description}
        attributes={metadata.attributes}
        fileName={fileName}
      />
    </div>
  );
}

function StepPin({
  preview,
  name,
  description,
  attributes,
  fileName,
  fileSize,
  mediaConfig,
  pinBusy,
  pinError,
  pinLog,
  onMakePermanent,
  showAdvancedJob,
  onToggleAdvanced,
  jobDraft,
  onJobDraft,
  onLoadJob,
  loading,
  mintEnabled,
  tokenUri,
  usingDevFallback,
  gatewayUrl,
}: {
  preview: string | null;
  name: string;
  description: string;
  attributes: Attribute[];
  fileName: string | null;
  fileSize: number | null;
  mediaConfig: MediaPinConfig | null;
  pinBusy: boolean;
  pinError: string | null;
  pinLog: string[];
  onMakePermanent: () => void;
  showAdvancedJob: boolean;
  onToggleAdvanced: () => void;
  jobDraft: string;
  onJobDraft: (value: string) => void;
  onLoadJob: () => void;
  loading: boolean;
  mintEnabled: boolean;
  tokenUri: string | null;
  usingDevFallback: boolean;
  gatewayUrl: string | null;
}) {
  const blocked = pinBlockedReason(mediaConfig);
  const payNetwork = networkLabel(mediaConfig?.network ?? 'eip155:84532');

  return (
    <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-6">
        <div>
          <h2 className="text-3xl font-bold">Make it permanent</h2>
          <p className="mt-3 text-muted">
            One USDC payment stores the artwork forever. After that, you can mint.
          </p>
        </div>

        <div className="rounded-lg border border-border p-4 text-sm">
          <div className="flex justify-between gap-4 border-b border-border pb-3">
            <span className="text-muted">Artwork</span>
            <span className="max-w-[260px] truncate font-medium">
              {fileName
                ? `${fileName}${fileSize != null ? ` · ${(fileSize / 1024).toFixed(1)} KB` : ''}`
                : 'No file yet — go back one step'}
            </span>
          </div>
          <div className="mt-3 flex justify-between gap-4 border-b border-border pb-3">
            <span className="text-muted">Title</span>
            <span className="max-w-[260px] truncate font-medium">{name || 'Untitled'}</span>
          </div>
          <div className="mt-3 flex justify-between gap-4">
            <span className="text-muted">Payment network</span>
            <span className="font-medium">{payNetwork}</span>
          </div>
        </div>

        {mediaConfig?.uploadMode === 'simulated' && (
          <p className="text-sm text-muted">
            This preview environment stores a test pin (not live Arweave) until a Turbo wallet is configured.
          </p>
        )}
        {blocked && <p className="text-sm text-error">{blocked}</p>}

        {mintEnabled && tokenUri ? (
          <div className="rounded-lg border border-border p-4 text-sm">
            <p className="font-medium">Ready to mint</p>
            <p className="mt-2 break-all font-mono text-xs">{tokenUri}</p>
            {gatewayUrl ? (
              <a className="mt-2 inline-block underline" href={gatewayUrl} target="_blank" rel="noreferrer">
                Open gateway
              </a>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className="studio-btn w-fit disabled:opacity-40"
            disabled={pinBusy || !fileName || Boolean(blocked)}
            onClick={onMakePermanent}
          >
            {pinBusy ? 'Working…' : 'Pay and make permanent'}
          </button>
        )}

        {pinError && <p className="text-sm text-error">{pinError}</p>}
        {pinLog.length > 0 && (
          <ol className="space-y-1 text-sm text-muted">
            {pinLog.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ol>
        )}

        {usingDevFallback && tokenUri && (
          <p className="text-sm text-muted">Dev fallback metadata URI: {tokenUri}</p>
        )}

        <button type="button" className="w-fit text-sm text-muted underline" onClick={onToggleAdvanced}>
          {showAdvancedJob ? 'Hide advanced' : 'Already have a pin job?'}
        </button>
        {showAdvancedJob && (
          <div className="flex flex-col gap-3 rounded-lg border border-dashed border-border p-4">
            <label className="block text-sm font-semibold">
              Upload job id
              <input
                className="studio-input mt-2"
                value={jobDraft}
                onChange={(event) => onJobDraft(event.target.value)}
                placeholder="job id"
              />
            </label>
            <button
              type="button"
              className="studio-btn-outline w-fit disabled:opacity-40"
              disabled={loading}
              onClick={onLoadJob}
            >
              {loading ? 'Checking…' : 'Use this job'}
            </button>
          </div>
        )}
      </div>
      <PreviewCard preview={preview} name={name} description={description} attributes={attributes} />
    </div>
  );
}

function StepMint({
  metadataUri,
  usingDevFallback,
  preview,
  name,
  description,
  attributes,
  mintBusy,
  mintError,
  txHash,
  mintedTokenId,
  listHref,
  chainId,
  receipt,
  onMint,
  is1155,
  amount,
  supplyMode,
  maxSupply,
}: {
  metadataUri: string | null;
  usingDevFallback: boolean;
  preview: string | null;
  name: string;
  description: string;
  attributes: Attribute[];
  mintBusy: boolean;
  mintError: string | null;
  txHash?: `0x${string}`;
  mintedTokenId: string | null;
  listHref: string;
  chainId: number;
  receipt: boolean;
  onMint: () => void;
  is1155: boolean;
  amount: number;
  supplyMode: 'open' | 'limited';
  maxSupply: number;
}) {
  return (
    <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-6">
        <div>
          <h2 className="text-3xl font-bold">Mint on-chain</h2>
          <p className="mt-3 text-muted">
            {usingDevFallback
              ? 'Uses the dev fallback metadata URI. '
              : 'Mints the permanent metadata link from the last step. '}
            {is1155 ? 'Multi-supply mint.' : '1/1 mint.'}
          </p>
        </div>
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex justify-between border-b border-border pb-3">
            <span className="text-muted">Metadata URI</span>
            <span className="max-w-[320px] truncate font-medium">{metadataUri ?? '—'}</span>
          </div>
          {is1155 && (
            <>
              <div className="flex justify-between border-b border-border pb-3">
                <span className="text-muted">Amount</span>
                <span className="font-medium">{amount}</span>
              </div>
              <div className="flex justify-between border-b border-border pb-3">
                <span className="text-muted">Supply</span>
                <span className="font-medium">
                  {supplyMode === 'open' ? 'Open' : `Limited to ${maxSupply}`}
                </span>
              </div>
            </>
          )}
        </div>
        <button
          type="button"
          className="studio-btn w-fit disabled:opacity-40"
          disabled={!metadataUri || receipt || (mintBusy && !mintError)}
          onClick={onMint}
        >
          {receipt ? 'Minted' : mintError ? 'Mint' : txHash ? 'Waiting for confirmation…' : mintBusy ? 'Confirm in wallet…' : 'Mint'}
        </button>
        {mintError && <p className="text-sm text-error">{mintError}</p>}
        {txHash && <TxHashLine chainId={chainId} hash={txHash} confirmed={receipt} />}
        {receipt && (
          <div className="rounded-lg border border-border p-4 text-sm">
            <p>Mint confirmed on-chain{mintedTokenId ? ` as token ${mintedTokenId}` : ''}.</p>
            <p className="mt-2 text-muted">
              {mintedTokenId
                ? 'List it on the auction house next. Studio will check approval and confirm the listing with a chain read.'
                : 'The receipt did not include a token id. You can still open the listing form and enter the id.'}
            </p>
            <Link href={listHref} className="studio-btn mt-4">
              List this token
            </Link>
          </div>
        )}
      </div>
      <PreviewCard preview={preview} name={name} description={description} attributes={attributes} />
    </div>
  );
}

function TxHashLine({ chainId, hash, confirmed }: { chainId: number; hash: string; confirmed: boolean }) {
  const href = txExplorerUrl(chainId, hash);
  return (
    <p className="text-sm text-muted">
      {confirmed ? 'Confirmed' : 'Submitted'}{' '}
      {href ? (
        <a className="break-all font-mono text-xs text-foreground underline" href={href} target="_blank" rel="noreferrer">
          {hash}
        </a>
      ) : (
        <span className="break-all font-mono text-xs text-foreground">{hash}</span>
      )}
    </p>
  );
}

function PreviewCard({
  preview,
  name,
  description,
  attributes,
  fileName,
}: {
  preview: string | null;
  name: string;
  description: string;
  attributes: Attribute[];
  fileName?: string;
}) {
  return (
    <div className="sticky top-8 rounded-lg border border-border">
      <div className="flex aspect-square items-center justify-center overflow-hidden rounded-t-lg bg-neutral-50">
        {preview ? (
          <img src={preview} alt={name || 'Token preview'} className="size-full object-cover" />
        ) : (
          <span className="text-sm text-muted">{fileName || 'No preview'}</span>
        )}
      </div>
      <div className="flex flex-col gap-3 p-5">
        <h3 className="text-lg font-semibold">{name || <span className="text-muted">Untitled</span>}</h3>
        {description && <p className="line-clamp-3 text-sm text-muted">{description}</p>}
        {attributes.filter((a) => a.trait_type && a.value).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {attributes
              .filter((a) => a.trait_type && a.value)
              .map((a, i) => (
                <span key={i} className="rounded-md border border-border px-2.5 py-1 text-xs">
                  <span className="text-muted">{a.trait_type}:</span> <span className="font-medium">{a.value}</span>
                </span>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
