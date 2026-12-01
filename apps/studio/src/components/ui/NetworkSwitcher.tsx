'use client';

import { useState, useRef, useEffect } from 'react';
import { useSwitchChain } from 'wagmi';
import { base, baseSepolia, mainnet } from 'wagmi/chains';
import { useActiveWallet } from '~/hooks/useActiveWallet';
import { cn } from '~/lib/utils';

const OPTIONS = [
  { id: baseSepolia.id, label: 'Base Sepolia', short: 'Sepolia' },
  { id: base.id, label: 'Base', short: 'Base' },
  { id: mainnet.id, label: 'Ethereum', short: 'ETH' },
] as const;

export function NetworkSwitcher({ className }: { className?: string }) {
  const { chainId, isConnected } = useActiveWallet();
  const { switchChainAsync, isPending, error } = useSwitchChain();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!isConnected) return null;

  const current = OPTIONS.find((option) => option.id === chainId);
  const label = current?.label ?? `Chain ${chainId}`;

  async function select(nextChainId: number) {
    setOpen(false);
    if (nextChainId === chainId) return;
    try {
      await switchChainAsync({ chainId: nextChainId });
    } catch {
      // Wallet rejection stays in the switcher error line.
    }
  }

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:border-foreground disabled:opacity-50"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={isPending}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="text-muted">Network</span>
        <span className="font-medium">{isPending ? 'Switching…' : label}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="text-muted">
          <path d="M3 4.5L6 7.5L9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute right-0 z-40 mt-2 min-w-[12rem] overflow-hidden rounded-lg border border-border bg-background shadow-sm"
        >
          {OPTIONS.map((option) => {
            const selected = option.id === chainId;
            return (
              <li key={option.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  className={cn(
                    'flex w-full items-center justify-between px-3 py-2.5 text-left text-sm hover:bg-neutral-50',
                    selected && 'font-medium',
                  )}
                  onClick={() => void select(option.id)}
                >
                  <span>{option.label}</span>
                  {selected && <span className="text-muted">Current</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p className="absolute right-0 top-full mt-1 max-w-[16rem] text-right text-xs text-error">
          {error.message || 'Could not switch network'}
        </p>
      )}
    </div>
  );
}
