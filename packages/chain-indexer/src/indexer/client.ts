import { createPublicClient, http, type PublicClient } from 'viem';
import { base, baseSepolia, mainnet } from 'viem/chains';

/**
 * RPC client cache keyed by `${chainId}:${rpcUrl}` so env overrides take effect cleanly.
 */
const clients = new Map<string, PublicClient>();

/**
 * Get or create a viem public client for a chain
 */
export function getPublicClient(chainId: number): PublicClient {
  const rpcUrl = getRpcUrl(chainId);
  const cacheKey = `${chainId}:${rpcUrl}`;
  const cached = clients.get(cacheKey);
  if (cached) {
    return cached;
  }

  const chain = getChain(chainId);

  const client = createPublicClient({
    chain,
    transport: http(rpcUrl, {
      timeout: 30_000,
      retryCount: 3,
      retryDelay: 1000,
    }),
  }) as unknown as PublicClient;

  clients.set(cacheKey, client);
  return client;
}

/**
 * Public-node defaults. Suitable for `eth_call` (snapshot seeding) and recent-block
 * `eth_getLogs` (live 1-minute cron). Historical archive `eth_getLogs` backfill
 * requires an archive RPC via `CHAIN_<id>_RPC_URL` (or an Alchemy/QuickNode/paid PublicNode key).
 */
export const DEFAULT_CHAIN_RPC_URLS: Partial<Record<number, string>> = {
  8453: 'https://base-rpc.publicnode.com',
  1: 'https://ethereum-rpc.publicnode.com',
};

/**
 * Secondary env var fallbacks already configured in apps/mvp on Vercel,
 * checked after `CHAIN_<id>_RPC_URL` and before `DEFAULT_CHAIN_RPC_URLS`.
 */
const FALLBACK_ENV_KEYS_BY_CHAIN: Partial<Record<number, string[]>> = {
  8453: ['BASE_RPC_URL', 'NEXT_PUBLIC_BASE_RPC_URL', 'NEXT_PUBLIC_RPC_URL', 'RPC_URL'],
  1: ['MAINNET_RPC_URL', 'NEXT_PUBLIC_MAINNET_RPC_URL'],
  84532: ['BASE_SEPOLIA_RPC_URL', 'NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL'],
};

/**
 * RPC URL from `CHAIN_<id>_RPC_URL`, then existing app RPC env vars,
 * falling back to `DEFAULT_CHAIN_RPC_URLS` for mainnets.
 */
export function getChainRpcUrl(chainId: number): string | undefined {
  const envKey = `CHAIN_${chainId}_RPC_URL`;
  const primary = process.env[envKey]?.trim();
  if (primary) return primary;

  const fallbackKeys = FALLBACK_ENV_KEYS_BY_CHAIN[chainId] ?? [];
  for (const key of fallbackKeys) {
    const val = process.env[key]?.trim();
    if (val) return val;
  }

  return DEFAULT_CHAIN_RPC_URLS[chainId];
}

function getRpcUrl(chainId: number): string {
  const rpcUrl = getChainRpcUrl(chainId);
  if (!rpcUrl) {
    throw new Error(
      `No RPC URL configured for chain ${chainId}. Set CHAIN_${chainId}_RPC_URL or use a chain with a default.`
    );
  }
  return rpcUrl;
}

/**
 * Get viem chain object
 */
function getChain(chainId: number) {
  switch (chainId) {
    case 8453: // Base
      return base;
    case 84532: // Base Sepolia
      return baseSepolia;
    case 1: // Ethereum Mainnet
      return mainnet;
    default:
      throw new Error(`Unsupported chain ID: ${chainId}`);
  }
}

/**
 * Get current block number with reorg safety margin
 * @param chainId - Chain ID
 * @param safetyMargin - Number of blocks to stay behind head (default: 3)
 */
export async function getSafeBlockNumber(chainId: number, safetyMargin = 3): Promise<bigint> {
  const client = getPublicClient(chainId);
  const latestBlock = await client.getBlockNumber();
  return latestBlock - BigInt(safetyMargin);
}

/**
 * Clear client cache (useful for testing)
 */
export function clearClientCache(): void {
  clients.clear();
}
