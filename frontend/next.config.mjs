/** @type {import('next').NextConfig} */
const nextConfig = {
  // The assistant's own API is the one part published to the internet: the
  // Android app is not a browser session, so it cannot go through a page's
  // server-side calls. Everything else stays reachable only from this process.
  // Its live connection is a WebSocket, which Next.js proxies through the same
  // rule. The address is fixed at build time, so a deployment that moves the
  // API off port 4000 must set API_BASE_URL when it builds as well.
  async rewrites() {
    const api = process.env.API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1';
    return [{ source: '/api/v1/assistant/:path*', destination: `${api}/assistant/:path*` }];
  },
  reactStrictMode: true,
  // Source maps would expose backend structure and internal naming to anyone
  // opening devtools on the customer portal.
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
};

export default nextConfig;
