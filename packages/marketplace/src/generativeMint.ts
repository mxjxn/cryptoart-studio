import { encodeFunctionData } from 'viem';

export const GENERATIVE_EXTENSION_MINT_ABI = [
  {
    name: 'mint',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'uri', type: 'string' },
      { name: 'paramsBlob', type: 'bytes' },
    ],
    outputs: [{ name: 'tokenId', type: 'uint256' }],
  },
] as const;

export function buildGenerativeExtensionMintCalldata(
  to: `0x${string}`,
  metadataUri: string,
  paramsBlob: `0x${string}`,
): `0x${string}` {
  return encodeFunctionData({
    abi: GENERATIVE_EXTENSION_MINT_ABI,
    functionName: 'mint',
    args: [to, metadataUri, paramsBlob],
  });
}