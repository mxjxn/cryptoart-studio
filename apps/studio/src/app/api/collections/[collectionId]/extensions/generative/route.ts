import { NextRequest, NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { and, eq } from 'drizzle-orm';
import { GENERATIVE_EXTENSION_BASE_URI } from '@cryptoart/generative';
import { getDatabase, collections, collectionExtensions } from '@cryptoart/db';
import { isGenerativeParametersExtension } from '~/lib/generativeExtension';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ collectionId: string }> },
) {
  try {
    const { collectionId } = await params;
    const db = getDatabase();
    const rows = await db
      .select()
      .from(collectionExtensions)
      .where(eq(collectionExtensions.collectionId, collectionId));

    const generative = rows.find((row) => isGenerativeParametersExtension(row)) ?? null;
    const fallback = rows.find((row) => row.status === 'active') ?? null;

    return NextResponse.json({
      generativeExtension: generative ?? fallback,
      extensions: rows,
    });
  } catch (error) {
    console.error('[GET generative extension] Error:', error);
    return NextResponse.json({ error: 'Failed to load extensions' }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ collectionId: string }> },
) {
  try {
    const { collectionId } = await params;
    const body = await req.json();
    const { ownerAddress, extensionAddress } = body as {
      ownerAddress?: string;
      extensionAddress?: string;
    };

    if (!ownerAddress || !isAddress(ownerAddress)) {
      return NextResponse.json({ error: 'Valid ownerAddress is required' }, { status: 400 });
    }
    if (!extensionAddress || !isAddress(extensionAddress)) {
      return NextResponse.json({ error: 'Valid extensionAddress is required' }, { status: 400 });
    }

    const db = getDatabase();
    const collectionRows = await db
      .select()
      .from(collections)
      .where(eq(collections.id, collectionId))
      .limit(1);
    const collection = collectionRows[0];
    if (!collection) {
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }
    if (collection.ownerAddress.toLowerCase() !== ownerAddress.toLowerCase()) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    await db
      .insert(collectionExtensions)
      .values({
        collectionId,
        chainId: collection.chainId,
        contractAddress: collection.contractAddress,
        extensionAddress,
        baseURI: GENERATIVE_EXTENSION_BASE_URI,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: [
          collectionExtensions.contractAddress,
          collectionExtensions.chainId,
          collectionExtensions.extensionAddress,
        ],
        set: {
          baseURI: GENERATIVE_EXTENSION_BASE_URI,
          status: 'active',
          unregisteredAt: null,
          unregisteredBlock: null,
        },
      });

    const saved = await db
      .select()
      .from(collectionExtensions)
      .where(
        and(
          eq(collectionExtensions.collectionId, collectionId),
          eq(collectionExtensions.extensionAddress, extensionAddress),
        ),
      )
      .limit(1);

    return NextResponse.json({ success: true, extension: saved[0] ?? null });
  } catch (error) {
    console.error('[POST generative extension] Error:', error);
    return NextResponse.json({ error: 'Failed to save generative extension' }, { status: 500 });
  }
}