/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Next 16 blocks dev-server resources requested from another origin. The browser tests and local use reach
  // `next dev` at 127.0.0.1, which Next does not treat as its own origin. This setting has no effect on `next start`.
  allowedDevOrigins: ["127.0.0.1"],
  // The repository keeps its own AGENTS.md at the root; `next dev` would otherwise write a second one here.
  agentRules: false,
  // The badge `next dev` draws in a corner would cover a button there: the rail's at the left, the map's at the right.
  // Build and runtime errors still show without it, and the built portal has no badge.
  devIndicators: false,
  // Pages moved into the portal's sections keep their old addresses working. The query string carries over.
  async redirects() {
    return [
      // The New work order page became the form on the schedule, opened by ?new=1.
      { source: "/book", destination: "/work-orders/schedule?new=1", permanent: true },
      { source: "/work-orders/new", destination: "/work-orders/schedule?new=1", permanent: true },
      { source: "/dispatch/follow-up", destination: "/work-orders/follow-up", permanent: true },
      // The Dispatch section became Optimize under work orders; its metroId and date mean the same.
      { source: "/dispatch", destination: "/work-orders/optimize", permanent: true },
      { source: "/time-off", destination: "/technicians/time-off", permanent: true },
      { source: "/dealerships", destination: "/branches", permanent: true },
      // The classic schedule became the work orders calendar; its date, week, view, metroId and placeJob mean the same.
      { source: "/schedule", destination: "/work-orders/schedule", permanent: true },
      // Solver Settings became Optimizer Settings.
      { source: "/settings/solver", destination: "/settings/optimizer", permanent: true },
    ];
  },
};

module.exports = nextConfig;
