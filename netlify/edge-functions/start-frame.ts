// /start is the ONE page that may be shown inside another site's iframe (the short
// start form, embedded in GoHighLevel landing pages). netlify.toml sends
// `X-Frame-Options: DENY` for every path and Netlify has no way to exempt one path
// from a `/*` header rule, so this runs for /start only and lifts it there.
// Every other page keeps DENY. The other two site-wide headers are re-stated here
// because Netlify does not apply netlify.toml headers to a path an edge function handles.
export default async (_request: Request, context: { next: () => Promise<Response> }) => {
  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.delete("x-frame-options");
  headers.set("Content-Security-Policy", "frame-ancestors *");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

export const config = { path: "/start" };
