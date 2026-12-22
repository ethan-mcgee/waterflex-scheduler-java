import { test as base, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

export { expect };
export type { APIRequestContext, Locator, Page };

/**
 * A portal page that takes input, or a page outside the portal's frame (an error page, an API answer), which has none
 * to wait for. The frame marks the document from an effect (app/portal/PortalShell.tsx), so the mark means React runs it.
 */
const USABLE = "html[data-hydrated], html:not(:has([data-portal-frame]))";

/** How many times slower than this machine the page's scripts run, to look for races a slower runner would lose. */
function cpuThrottle(): number | null {
  const asked = process.env.UI_CPU_THROTTLE;
  if (asked === undefined || asked === "") return null;
  const rate = Number(asked);
  if (!Number.isFinite(rate) || rate < 1) throw new Error(`UI_CPU_THROTTLE is "${asked}": expected a number of at least 1`);
  return rate;
}

/**
 * Makes loading a page wait until it can be used. The server's page shows, and Playwright counts it loaded, before React
 * attaches a single handler: a click in between is lost or lands on a page about to change. A test about that moment
 * asks for it with `waitUntil: "commit"`.
 */
function waitsUntilUsable(page: Page): void {
  const rate = cpuThrottle();
  const slowed = rate === null ? Promise.resolve() : page.context().newCDPSession(page)
    .then(session => session.send("Emulation.setCPUThrottlingRate", { rate }));
  // Reported by the navigation that waits for it, not as an unhandled rejection before then.
  slowed.catch(() => {});
  const goto = page.goto.bind(page), reload = page.reload.bind(page);
  const usable = () => page.locator(USABLE).waitFor({ state: "attached" });
  page.goto = async (url, options) => {
    await slowed;
    const response = await goto(url, options);
    if (options?.waitUntil !== "commit") await usable();
    return response;
  };
  page.reload = async options => {
    const response = await reload(options);
    if (options?.waitUntil !== "commit") await usable();
    return response;
  };
}

/** Playwright's test for the portal, which every spec uses: each page it opens is ready to be used once it has loaded. */
export const test = base.extend({
  context: async ({ context }, provide) => {
    context.on("page", waitsUntilUsable);
    await provide(context);
  },
});
