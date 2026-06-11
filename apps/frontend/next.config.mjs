/** @type {import('next').NextConfig} */
const nextConfig = {
  // Transpile workspace packages so Next can process their TypeScript source
  transpilePackages: ['@voting/shared'],
  
  // Ensure local source is used over node_modules
  experimental: {
    externalDir: true,
  },

  // Security headers (Requirement 6.5)
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=self, microphone=(), geolocation=()' },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains; preload',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
