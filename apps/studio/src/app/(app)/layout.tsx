'use client';

import Link from 'next/link';
import { ThemeToggle } from '~/components/ThemeToggle';
import { NetworkSwitcher } from '~/components/ui/NetworkSwitcher';
import { WalletPill } from '~/components/ui/WalletPill';
import { useActiveWallet } from '~/hooks/useActiveWallet';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { address, isConnected, chainName, chainId } = useActiveWallet();

  return (
    <>
      <header className="flex h-[87px] items-center justify-between border-b border-border px-6 md:px-12">
        <div className="flex items-center gap-8">
          <Link
            href={isConnected ? '/dashboard' : '/'}
            className="font-display text-xl tracking-tight text-foreground"
          >
            cryptoart.studio
          </Link>
          {isConnected && (
            <nav className="flex items-center gap-4">
              <Link href="/dashboard" className="text-sm font-medium text-foreground hover:underline">
                My Collections
              </Link>
              <Link href="/media" className="hidden text-sm text-muted transition-colors hover:text-foreground sm:inline">
                Media
              </Link>
              <Link href="/collections/new" className="studio-btn-outline px-3.5 py-1.5 text-sm">
                New Collection
              </Link>
            </nav>
          )}
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle />
          {isConnected && <NetworkSwitcher />}
          {isConnected && address && <WalletPill address={address} chainName={chainName} />}
        </div>
      </header>
      {isConnected && (
        <div className="flex h-[35px] items-center gap-2 border-b border-border px-6 md:px-12">
          <span className="text-[13px] text-muted">
            Signing as {chainName}
            {chainId === 8453
              ? ' — use Base for ETH/USDC permanence payments'
              : chainId === 84532
                ? ' — use Base Sepolia for test collections'
                : ''}
          </span>
        </div>
      )}
      <main className="flex-1">{children}</main>
    </>
  );
}
