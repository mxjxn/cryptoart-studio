'use client';

import Link from 'next/link';

export default function MediaPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-3xl font-bold">Media</h1>
      <p className="mt-3 text-muted">
        Permanent storage is part of minting now. Open a collection and use Mint — paying for Arweave and minting happen in one step.
      </p>
      <Link href="/dashboard" className="studio-btn mt-8 inline-flex">
        My Collections
      </Link>
      <p className="mt-6 text-sm text-muted">
        Need the standalone ops page?{' '}
        <Link href="/media/upload" className="underline">
          Open paid media tools
        </Link>
        .
      </p>
    </div>
  );
}
