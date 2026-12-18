/**
 * A browser `fetch` to the portal that tells a portal it cannot reach (stopped, restarting, offline) apart from an
 * answer: the browser's own "Failed to fetch" TypeError becomes {@link PortalUnreachable} with a message for a person.
 */

export const UNREACHABLE = "Could not reach the portal. Check that it is running, then try again.";

export class PortalUnreachable extends Error {
  constructor() { super(UNREACHABLE); this.name = "PortalUnreachable"; }
}

export async function portalFetch(input: string, init?: RequestInit): Promise<Response> {
  try { return await fetch(input, init); }
  catch (error) {
    // An abort is the caller's own doing, not a portal that is down.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new PortalUnreachable();
  }
}
