import { GENERATIVE_EXTENSION_BASE_URI } from '@cryptoart/generative';

export type CollectionExtensionRow = {
  extensionAddress: string;
  baseURI: string | null;
  status: string;
};

export function isGenerativeParametersExtension(row: CollectionExtensionRow): boolean {
  if (row.status !== 'active') return false;
  if (row.baseURI === GENERATIVE_EXTENSION_BASE_URI) return true;
  return false;
}

export function pickGenerativeParametersExtension(
  extensions: CollectionExtensionRow[] | undefined,
  explicitAddress?: string | null,
): string | null {
  if (explicitAddress) return explicitAddress;
  if (!extensions?.length) return null;
  const marked = extensions.find((row) => isGenerativeParametersExtension(row));
  if (marked) return marked.extensionAddress;
  if (extensions.length === 1 && extensions[0]?.status === 'active') {
    return extensions[0].extensionAddress;
  }
  return null;
}