import { NextRequest, NextResponse } from 'next/server';
import { encodeFunctionData, isAddress } from 'viem';
import { eq } from 'drizzle-orm';
import { encodeGenerativeParamsBlob, type GenerativeParamsMap } from '@cryptoart/generative';
import { buildGenerativeExtensionMintCalldata } from '@cryptoart/marketplace';
import { getDatabase, collections, collectionExtensions } from '@cryptoart/db';
import { pickGenerativeParametersExtension } from '~/lib/generativeExtension';

const ERC721_MINT_ABI = [
  {
    name: 'mint',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'uri', type: 'string' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

const ERC1155_MINT_ABI = [
  {
    name: 'mint',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'maxSupply_', type: 'uint256' },
      { name: 'tokenURI_', type: 'string' },
    ],
    outputs: [{ name: 'tokenId', type: 'uint256' }],
  },
] as const;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ collectionId: string }> },
) {
  try {
    const { collectionId } = await params;
    const body = await req.json();
    const {
      to,
      metadataUri,
      uploadJobId,
      amount = 1,
      maxSupply = 0,
      mintMode = 'default',
      extensionAddress,
      generativeParams,
    } = body as {
      to?: string;
      metadataUri?: string;
      uploadJobId?: string;
      amount?: number;
      maxSupply?: number;
      mintMode?: 'default' | 'generative';
      extensionAddress?: string;
      generativeParams?: GenerativeParamsMap;
    };

    if (!to || !isAddress(to)) {
      return NextResponse.json({ error: 'Valid to address is required' }, { status: 400 });
    }
    if (!metadataUri || typeof metadataUri !== 'string') {
      return NextResponse.json(
        { error: 'Confirmed metadataUri is required (ar://… or https gateway)' },
        { status: 400 },
      );
    }

    const db = getDatabase();
    const rows = await db.select().from(collections).where(eq(collections.id, collectionId)).limit(1);
    const collection = rows[0];
    if (!collection) {
      return NextResponse.json({ error: 'Collection not found' }, { status: 404 });
    }

    const standard = (collection.tokenStandard as 'erc721' | 'erc1155' | null) ?? 'erc721';
    const contractAddress = collection.contractAddress as `0x${string}`;

    let txTo = contractAddress;
    let data: `0x${string}`;

    if (mintMode === 'generative') {
      if (standard !== 'erc721') {
        return NextResponse.json(
          { error: 'Parametric generative mint requires an ERC-721 collection' },
          { status: 400 },
        );
      }

      const extensions = await db
        .select()
        .from(collectionExtensions)
        .where(eq(collectionExtensions.collectionId, collectionId));

      const resolvedExtension = pickGenerativeParametersExtension(
        extensions,
        extensionAddress?.trim() || null,
      );

      if (!resolvedExtension || !isAddress(resolvedExtension)) {
        return NextResponse.json(
          {
            error:
              'No GenerativeParametersExtension registered for this collection. Add the extension address under Collection settings.',
          },
          { status: 400 },
        );
      }

      const paramsBlob = encodeGenerativeParamsBlob(generativeParams);
      data = buildGenerativeExtensionMintCalldata(to as `0x${string}`, metadataUri, paramsBlob);
      txTo = resolvedExtension as `0x${string}`;

      return NextResponse.json({
        txRequest: {
          to: txTo,
          data,
          from: to,
          chainId: collection.chainId,
        },
        tokenStandard: standard,
        mintMode: 'generative',
        extensionAddress: resolvedExtension,
        paramsBlob,
        uploadJobId: uploadJobId ?? null,
        metadataUri,
      });
    }

    if (standard === 'erc1155') {
      const qty = Number(amount);
      const cap = Number(maxSupply);
      if (!Number.isFinite(qty) || qty < 1) {
        return NextResponse.json({ error: 'amount must be >= 1' }, { status: 400 });
      }
      if (!Number.isFinite(cap) || cap < 0) {
        return NextResponse.json({ error: 'maxSupply must be >= 0 (0 = open)' }, { status: 400 });
      }
      data = encodeFunctionData({
        abi: ERC1155_MINT_ABI,
        functionName: 'mint',
        args: [to as `0x${string}`, BigInt(qty), BigInt(cap), metadataUri],
      });
    } else {
      data = encodeFunctionData({
        abi: ERC721_MINT_ABI,
        functionName: 'mint',
        args: [to as `0x${string}`, metadataUri],
      });
    }

    return NextResponse.json({
      txRequest: {
        to: txTo,
        data,
        from: to,
        chainId: collection.chainId,
      },
      tokenStandard: standard,
      mintMode: 'default',
      uploadJobId: uploadJobId ?? null,
      metadataUri,
    });
  } catch (error) {
    console.error('[POST /api/collections/:id/mint] Error:', error);
    return NextResponse.json({ error: 'Failed to prepare mint' }, { status: 500 });
  }
}