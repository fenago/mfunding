// Build-time entry: renders ONE public route to static HTML, with no browser.
//
// This file is compiled by Vite in SSR mode and run by scripts/prerender.mjs
// after `vite build`. It is never part of the bundle a visitor downloads.
// It uses the same route table as the live app (src/router), so a prerendered
// page is the same component tree a browser would mount at that address.
//
// React's `prerender` (react-dom/static) is the API React documents for static
// generation: it resolves only when every Suspense boundary has finished.
import { StrictMode } from "react";
// prerenderToNodeStream, not prerender: the lockfile pins react-dom 19.1, whose
// Node build of react-dom/static exports only the Node-stream form (Netlify's
// build failed on the missing `prerender` export). Both exist from 19.2 on.
import { prerenderToNodeStream } from "react-dom/static";
import {
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
  type RouteObject,
} from "react-router-dom";
import { HelmetProvider, type HelmetServerState } from "react-helmet-async";
import { routes } from "./router";
import { installEasternTime } from "./utils/time";
import { products } from "./data/products";
import { creProducts } from "./data/cre-products";
import { setPrerenderData, type PrerenderData } from "./lib/prerenderData";

installEasternTime();

/** Every path the router declares directly under the root layout ("/about", "/business-loans/:slug"…). */
export function routerPaths(): string[] {
  const out: string[] = [];
  const walk = (list: RouteObject[], base: string) => {
    for (const r of list) {
      const p = r.path
        ? r.path.startsWith("/")
          ? r.path
          : `${base.replace(/\/$/, "")}/${r.path}`
        : base;
      if (r.path) out.push(p);
      else if (r.index) out.push(base);
      if (r.children) walk(r.children, p);
    }
  };
  walk(routes, "/");
  return [...new Set(out)];
}

/** The product pages, read from the same data files the pages render from. */
export const dynamicRoutes: Record<string, string[]> = {
  "/business-loans/:slug": products.map((p) => p.slug),
  "/real-estate/:slug": creProducts.map((p) => p.slug),
};

export interface RenderResult {
  /** HTML that goes inside <div id="root">. */
  html: string;
  /** Tags for <head>, as react-helmet-async produced them for this page. */
  head: { title: string; meta: string; link: string; script: string };
  /** Set when the route answered with a redirect instead of a page. */
  redirect: string | null;
  /** Errors React reported while rendering. Any entry fails the build. */
  errors: string[];
}

export async function render(path: string, data: PrerenderData = {}): Promise<RenderResult> {
  const errors: string[] = [];
  const handler = createStaticHandler(routes);
  const context = await handler.query(new Request(`https://mfunding.net${path}`));
  if (context instanceof Response) {
    return {
      html: "",
      head: { title: "", meta: "", link: "", script: "" },
      redirect: context.headers.get("Location") ?? "(unknown)",
      errors,
    };
  }
  const router = createStaticRouter(handler.dataRoutes, context);
  const helmetContext: { helmet?: HelmetServerState } = {};

  setPrerenderData(data);
  try {
    const { prelude } = await prerenderToNodeStream(
      <StrictMode>
        <HelmetProvider context={helmetContext}>
          <StaticRouterProvider router={router} context={context} hydrate={false} />
        </HelmetProvider>
      </StrictMode>,
      {
        onError(err) {
          errors.push(err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err));
        },
      },
    );
    const chunks: Buffer[] = [];
    for await (const chunk of prelude) chunks.push(Buffer.from(chunk));
    const html = Buffer.concat(chunks).toString("utf8");
    const h = helmetContext.helmet;
    return {
      html,
      head: {
        title: h?.title.toString() ?? "",
        meta: h?.meta.toString() ?? "",
        link: h?.link.toString() ?? "",
        script: h?.script.toString() ?? "",
      },
      redirect: null,
      errors,
    };
  } finally {
    setPrerenderData(null);
  }
}
