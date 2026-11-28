import { NextResponse } from 'next/server';
import { BASE_NETWORK, BASE_SEPOLIA_NETWORK, resolveAllowMockPayment } from '@cryptoart/media';

export const dynamic = 'force-dynamic';

export async function GET() {
  const isProd = process.env.NODE_ENV === 'production';
  const isVercelProduction = process.env.VERCEL_ENV === 'production';
  const allowMock = isVercelProduction
    ? false
    : resolveAllowMockPayment({
        CRYPTOART_MEDIA_ALLOW_MOCK_PAYMENT: process.env.CRYPTOART_MEDIA_ALLOW_MOCK_PAYMENT,
        NODE_ENV: process.env.NODE_ENV,
      });
  const uploadMode = process.env.TURBO_PRIVATE_KEY
    ? 'turbo'
    : isProd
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
    hasTurbo: Boolean(process.env.TURBO_PRIVATE_KEY || process.env.ARWEAVE_JWK),
    hasFacilitator: Boolean(process.env.X402_FACILITATOR_URL),
    network: process.env.CRYPTOART_MEDIA_NETWORK ?? (isProd ? BASE_NETWORK : BASE_SEPOLIA_NETWORK),
    uploadMode,
    uploaderType: process.env.ARWEAVE_UPLOADER || 'turbo',
    maxFileSize,
    maxFileSizeMB: Math.floor(maxFileSize / 1024 / 1024),
    tempUploadTtlSeconds: tempTtlSeconds,
  });
}
