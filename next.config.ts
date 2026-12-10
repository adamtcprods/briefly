import type { NextConfig } from 'next';
import { MULTIPART_OVERHEAD_BYTES, sourceUploadLimits } from './lib/request-body';

const config: NextConfig = {
  serverExternalPackages: ['pdfjs-dist'],
  // The auth proxy clones request bodies before the upload route can validate them.
  experimental: { proxyClientMaxBodySize: sourceUploadLimits().max + MULTIPART_OVERHEAD_BYTES },
};
export default config;
