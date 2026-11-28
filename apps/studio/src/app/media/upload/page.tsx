'use client';

import { useEffect, useState } from 'react';
import { getWalletClient } from '@wagmi/core';
import { useAccount, useSignMessage, useSignTypedData, useSwitchChain } from 'wagmi';
import { ConnectWalletButton } from '~/components/ConnectWalletButton';
import { wagmiConfig } from '~/components/providers/WagmiProvider';
import { useStudioSession } from '~/hooks/useStudioSession';
import {
  fetchMediaPinConfig,
  networkLabel,
  pinArtwork,
  pinBlockedReason,
  type MediaPinConfig,
} from '../pinArtwork';
import { usePinnedMedia } from '../usePinnedMedia';

export default function MediaUploadPage() {
  const { address, chain } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();
  const { switchChainAsync } = useSwitchChain();
  const { session, verify } = useStudioSession();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('Artwork');
  const [config, setConfig] = useState<MediaPinConfig | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const pinned = usePinnedMedia(jobId, refreshKey);

  useEffect(() => {
    let cancel = false;
    fetchMediaPinConfig()
      .then((body) => {
        if (!cancel) setConfig(body);
      })
      .catch(() => {
        if (!cancel) setConfig(null);
      });
    return () => {
      cancel = true;
    };
  }, []);

  async function payAndPin() {
    if (!file || !session.data || !address) return;
    setBusy(true);
    setError(null);
    setLog([]);
    setJobId(null);
    try {
      const mediaConfig = config ?? await fetchMediaPinConfig();
      setConfig(mediaConfig);
      const blocked = pinBlockedReason(mediaConfig);
      if (blocked) throw new Error(blocked);
      const prefersEth = (mediaConfig.paymentModes ?? []).includes('base-eth')
        || Boolean(mediaConfig.creditDestination);
      const result = await pinArtwork({
        file,
        title: name,
        address,
        chainId: chain?.id,
        config: mediaConfig,
        paymentMode: prefersEth ? 'base-eth' : 'usdc',
        signTypedData: (args) => signTypedDataAsync(args),
        sendTransaction: async ({ to, value, data, chainId: payChainId }) => {
          const wallet = await getWalletClient(wagmiConfig, payChainId ? { chainId: payChainId } : undefined);
          if (!wallet) throw new Error('Connect a wallet to pay for permanent storage.');
          return wallet.sendTransaction({ to, value, data });
        },
        switchChain: (chainId) => switchChainAsync({ chainId }),
        onNote: (message) => setLog((current) => [...current, message]),
      });
      setJobId(result.jobId);
      setRefreshKey((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pin failed');
    } finally {
      setBusy(false);
    }
  }

  const blocked = pinBlockedReason(config);
  const prefersEth = (config?.paymentModes ?? []).includes('base-eth')
    || Boolean(config?.creditDestination);

  return (
    <div className="mx-auto max-w-2xl px-6 py-16">
      <div className="studio-card space-y-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Studio · paid media</p>
          <h1 className="mt-2 text-3xl font-bold">Make artwork permanent</h1>
          <p className="mt-3 text-sm leading-6 text-muted">
            {prefersEth
              ? 'Pay once in Base ETH (you fund Turbo credits directly), store the file forever, then mint from the collection page.'
              : 'Pay once in USDC, store the file forever, then mint from the collection page.'}
          </p>
        </div>
        {config?.uploadMode === 'simulated' && (
          <p className="text-sm text-muted">
            No Turbo wallet is set here, so this pin is simulated and will not land on Arweave.
          </p>
        )}
        {blocked && <p className="text-sm text-red-600">{blocked}</p>}
        {config && config.allowMockPayment === false && !blocked && (
          <p className="text-sm text-muted">
            {prefersEth
              ? 'You will send Base ETH to Turbo so storage credits land on this studio wallet.'
              : `You will sign a USDC authorization on ${networkLabel(config.network ?? 'eip155:84532')}.`}
          </p>
        )}
        <ConnectWalletButton />
        {address && !session.data && (
          <button
            type="button"
            className="studio-btn"
            disabled={verify.isPending}
            onClick={() => void verify.mutateAsync({
              address,
              chainId: chain?.id ?? 84532,
              sign: (message) => signMessageAsync({ message }),
            })}
          >
            {verify.isPending ? 'Signing…' : 'Create SIWE session'}
          </button>
        )}
        {session.data && <p className="text-sm">Signed in as {session.data.address}</p>}
        <label className="block text-sm font-semibold">
          Artwork file
          <input
            className="mt-2 block w-full text-sm"
            type="file"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setJobId(null);
              setLog([]);
            }}
          />
        </label>
        <label className="block text-sm font-semibold">
          Title
          <input className="studio-input mt-2" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <button
          type="button"
          className="studio-btn disabled:cursor-not-allowed disabled:opacity-40"
          disabled={!file || !session.data || busy || Boolean(blocked)}
          onClick={() => void payAndPin()}
        >
          {busy ? 'Working…' : prefersEth ? 'Pay ETH and make permanent' : 'Pay and make permanent'}
        </button>
        {(verify.error || error) && <p className="text-sm text-red-600">{error ?? verify.error?.message}</p>}
        <ol className="space-y-1 text-sm text-muted">
          {log.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ol>
        {pinned.error && <p className="text-sm text-red-600">{pinned.error}</p>}
        {pinned.pin && (
          <div className="space-y-2 text-sm">
            <p>Artwork <a className="underline" href={pinned.pin.mediaGatewayUrl}>{pinned.pin.mediaUri}</a></p>
            {pinned.pin.metadataUri && pinned.pin.metadataGatewayUrl && (
              <p>Metadata <a className="underline" href={pinned.pin.metadataGatewayUrl}>{pinned.pin.metadataUri}</a></p>
            )}
            <p className="text-muted">{pinned.pin.mintEnabled ? 'Ready to mint from your collection.' : 'Mint is still locked.'}</p>
          </div>
        )}
      </div>
    </div>
  );
}
