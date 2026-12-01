'use client';

import { useState } from 'react';
import { isAddress } from 'viem';
import { useActiveWallet } from '~/hooks/useActiveWallet';
import { type CollectionExtension } from '~/hooks/useCollections';
import { isGenerativeParametersExtension } from '~/lib/generativeExtension';

export function GenerativeExtensionSettings({
  collectionId,
  ownerAddress,
  extensions,
  onSaved,
}: {
  collectionId: string;
  ownerAddress: string;
  extensions: CollectionExtension[] | undefined;
  onSaved: () => void;
}) {
  const { address } = useActiveWallet();
  const active = extensions?.find((row) => isGenerativeParametersExtension(row));
  const [draft, setDraft] = useState(active?.extensionAddress ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isOwner = address?.toLowerCase() === ownerAddress.toLowerCase();

  async function save() {
    if (!isOwner) {
      setError('Connect the collection owner wallet');
      return;
    }
    if (!isAddress(draft)) {
      setError('Enter a valid extension contract address');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/collections/${collectionId}/extensions/generative`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ownerAddress: address, extensionAddress: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 rounded-lg border border-border p-6">
      <h3 className="text-lg font-semibold">Generative parameters extension</h3>
      <p className="mt-1 text-sm text-muted">
        Link a deployed <code className="text-foreground">GenerativeParametersExtension</code> so parametric mints use{' '}
        <code className="text-foreground">extension.mint()</code> instead of owner{' '}
        <code className="text-foreground">mint()</code>.
      </p>
      {active && (
        <p className="mt-3 text-sm">
          Active: <span className="font-mono text-xs">{active.extensionAddress}</span>
        </p>
      )}
      <label className="mt-4 block text-sm font-medium">
        Extension address
        <input
          className="studio-input mt-2 font-mono text-xs"
          value={draft}
          onChange={(e) => setDraft(e.target.value.trim())}
          placeholder="0x…"
          disabled={!isOwner}
        />
      </label>
      <button
        type="button"
        className="studio-btn mt-4 disabled:opacity-40"
        disabled={!isOwner || busy}
        onClick={() => void save()}
      >
        {busy ? 'Saving…' : 'Save extension'}
      </button>
      {!isOwner && (
        <p className="mt-2 text-xs text-muted">Switch to the owner wallet to register an extension.</p>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}