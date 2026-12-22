import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: [
    '@databridge/contracts',
    '@databridge/schema-engine',
    '@databridge/migration-planner',
    '@databridge/merge-engine',
  ],
};

export default nextConfig;
