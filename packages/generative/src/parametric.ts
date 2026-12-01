/**
 * Parametric keys use the same `artist.<label>` convention as GenerativeParametersExtension tests.
 * Values are stored in the mint-time params blob (JSON) and can be mirrored via `setTokenParameter`.
 */

export const GENERATIVE_PARAMS_BLOB_VERSION = 1;
export const GENERATIVE_EXTENSION_BASE_URI = 'cryptoart:generative-parameters' as const;

export type GenerativeParamValue = string | number | boolean;

export type GenerativeParamsMap = Record<string, GenerativeParamValue>;

export type GenerativeParamsBlobDocument = {
  v: typeof GENERATIVE_PARAMS_BLOB_VERSION;
  params: GenerativeParamsMap;
};

/** Stable artist parameter namespace (matches `keccak256("artist.hue")` on-chain). */
export function artistParamLabel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) throw new Error('Parameter key is required');
  if (trimmed.startsWith('artist.')) return trimmed;
  return `artist.${trimmed}`;
}

export function normalizeGenerativeParams(params: GenerativeParamsMap | undefined): GenerativeParamsMap {
  if (!params) return {};
  const out: GenerativeParamsMap = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const label = key.includes('.') ? key.trim() : artistParamLabel(key);
    out[label] = value;
  }
  return out;
}

export function encodeGenerativeParamsBlob(params: GenerativeParamsMap | undefined): `0x${string}` {
  const doc: GenerativeParamsBlobDocument = {
    v: GENERATIVE_PARAMS_BLOB_VERSION,
    params: normalizeGenerativeParams(params),
  };
  const json = JSON.stringify(doc);
  const hex = Buffer.from(json, 'utf8').toString('hex');
  return `0x${hex}` as const;
}

export function decodeGenerativeParamsBlob(blob: `0x${string}` | string): GenerativeParamsBlobDocument | null {
  try {
    const raw = blob.startsWith('0x') ? blob.slice(2) : blob;
    if (!raw) return { v: GENERATIVE_PARAMS_BLOB_VERSION, params: {} };
    const json = Buffer.from(raw, 'hex').toString('utf8');
    const parsed = JSON.parse(json) as GenerativeParamsBlobDocument;
    if (parsed?.v !== GENERATIVE_PARAMS_BLOB_VERSION || typeof parsed.params !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** URL query helper for hybrid metadata (see docs/generative-html-nfts.md). */
export function generativeAnimationUrlQuery(params: GenerativeParamsMap): string {
  const normalized = normalizeGenerativeParams(params);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(normalized)) {
    const short = key.startsWith('artist.') ? key.slice('artist.'.length) : key;
    search.set(`param.${short}`, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}