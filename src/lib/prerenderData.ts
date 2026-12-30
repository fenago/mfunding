// Data a prerendered page was built with, so the first paint in the browser
// shows the same thing the static HTML did instead of a "Loading…" line.
//
// Build time: scripts/prerender.mjs fetches PUBLIC data (the same anonymous
// read the browser makes) and hands it to the render through setPrerenderData.
// Browser: the same JSON sits in <script id="mf-prerender-data"> on that one
// page. Pages still refetch after mounting, so this is only the starting value.
//
// Only data the public site already shows to a signed-out visitor may go here:
// it is written into static HTML and into a public repository's build output.
import type { BlogPost } from "../services/blogService";

export interface PrerenderData {
  /** Published articles (blog_posts where published = true). */
  posts?: BlogPost[];
}

const SCRIPT_ID = "mf-prerender-data";
let serverData: PrerenderData | null = null;
let clientData: PrerenderData | null | undefined;

/** Build time only. */
export function setPrerenderData(data: PrerenderData | null): void {
  serverData = data;
}

export function getPrerenderData(): PrerenderData | null {
  if (typeof document === "undefined") return serverData;
  if (clientData === undefined) {
    clientData = null;
    try {
      const el = document.getElementById(SCRIPT_ID);
      if (el?.textContent) clientData = JSON.parse(el.textContent) as PrerenderData;
    } catch {
      clientData = null; // unreadable → behave exactly like a page with no data
    }
  }
  return clientData;
}

/**
 * True when this page load began on HTML that was built ahead of time.
 * Read once, at module load, before React replaces the contents of #root.
 */
export const WAS_PRERENDERED: boolean =
  typeof document !== "undefined" &&
  document.getElementById("root")?.hasAttribute("data-prerendered") === true;
