import { describe, expect, it } from 'vitest';
import {
  artistParamLabel,
  decodeGenerativeParamsBlob,
  encodeGenerativeParamsBlob,
  generativeAnimationUrlQuery,
  normalizeGenerativeParams,
} from './parametric';

describe('artistParamLabel', () => {
  it('prefixes bare keys', () => {
    expect(artistParamLabel('hue')).toBe('artist.hue');
    expect(artistParamLabel('artist.hue')).toBe('artist.hue');
  });
});

describe('encodeGenerativeParamsBlob', () => {
  it('round-trips JSON params', () => {
    const blob = encodeGenerativeParamsBlob({ hue: 42, slow: true });
    const decoded = decodeGenerativeParamsBlob(blob);
    expect(decoded?.params['artist.hue']).toBe(42);
    expect(decoded?.params['artist.slow']).toBe(true);
  });

  it('normalizes keys', () => {
    const params = normalizeGenerativeParams({ hue: 10, 'artist.depth': 3 });
    expect(params['artist.hue']).toBe(10);
    expect(params['artist.depth']).toBe(3);
  });
});

describe('generativeAnimationUrlQuery', () => {
  it('emits param.* query pairs', () => {
    expect(generativeAnimationUrlQuery({ hue: 180 })).toBe('?param.hue=180');
  });
});