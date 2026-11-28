import { NextResponse } from 'next/server';
import { BASE_NETWORK, BASE_SEPOLIA_NETWORK, resolveAllowMockPayment } from '@cryptoart/media';

export const dynamic = 'force-dynamic';

export async function GET() {
  const isProd = process.env.NODE_ENV === 'production';
  const isVercelProduction = process.env.VERCEL_ENV === 'production';
  const isVercelPreview = process.env.VERCEL_ENV === 'preview';
  const allowMock = isVercelProduction
    ? false
    : resolveAllowMockPayment({
        CRYPTOART_MEDIA_ALLOW_MOCK_PAYMENT: process.env.CRYPTOART_MEDIA_ALLOW_MOCK_PAYMENT,
        NODE_ENV: process.env.NODE_ENV,
      });
  // Preview deploys report NODE_ENV=production. Without a Turbo key they still
  // use the simulated uploader in platform.ts — do not call that "unconfigured".
  const hasTurboKey = Boolean(process.env.TURBO_PRIVATE_KEY || process.env.ARWEAVE_JWK);
  const uploadMode = hasTurboKey
    ? 'turbo'
    : isVercelProduction
      ? 'unconfigured'
      : 'simulated';
  const maxFileSize = process.env.CRYPTOART_MEDIA_MAX_FILE_SIZE
    ? parseInt(process.env.CRYPTOART_MEDIA_MAX_FILE_SIZE, 10)
    : 100 * 1024 * 1024;
  const tempTtlSeconds = process.env.CRYPTOART_MEDIA_TEMP_TTL_SECONDS
    ? parseInt(process.env.CRYPTOART_MEDIA_TEMP_TTL_SECONDS, 10)
    : 604800;

  return NextResponse.json({
    allowMockPayment: allowMock,
    hasTurbo: hasTurboKey,
    hasFacilitator: Boolean(process.env.X402_FACILITATOR_URL),
    network: process.env.CRYPTOART_MEDIA_NETWORK ?? (
      isVercelProduction || (isProd && !isVercelPreview) ? BASE_NETWORK : BASE_SEPOLIA_NETWORK
    ),
    uploadMode,
    uploaderType: process.env.ARWEAVE_UPLOADER || 'turbo',
    maxFileSize,
    maxFileSizeMB: Math.floor(maxFileSize / 1024 / 1024),
    tempUploadTtlSeconds: tempTtlSeconds,
  });
}
