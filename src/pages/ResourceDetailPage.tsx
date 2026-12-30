// ResourceDetailPage — the long-form article template on the Momentum OS design.
// Restyled in place: same route (/resources/:slug), same blog data + SEO/schema.
// The priority here is beautiful, calm long-form reading typography inside the OS look:
// a narrow measure, generous line height, mono meta, and the green signal used sparingly.
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import ScrollToTop from "../components/ui/ScrollToTop";
import { OS_CSS, useOSFonts } from "../components/landing/os/OSKit";
import OSNav from "../components/landing/os/OSNav";
import OSFooter from "../components/landing/os/OSFooter";
import { getPostBySlug, type BlogPost } from "../services/blogService";
import SEO, { generateArticleSchema, generateFAQSchema } from "../components/seo/SEO";
import ArticleBody, { bodyLinks, extractFaqs, safeImageUrl } from "../components/resources/ArticleBody";
import { getPrerenderData } from "../lib/prerenderData";

// Closing block: product links under every article. Kept low-pressure on purpose.
const EXPLORE = [
  { to: "/business-loans/merchant-cash-advance", label: "Merchant Cash Advance" },
  { to: "/business-loans/line-of-credit", label: "Business Line of Credit" },
  { to: "/business-loans", label: "All Funding Products" },
];
// An article that already points the reader at one of these has its own next step,
// so the template does not add a second one underneath it.
const OWN_NEXT_STEP = /^(\/apply|\/assessments\/|\/calculators\/|\/contact|tel:)/;

const SITE = "https://mfunding.net";
/** Link previews need a full address: "/guides/cover.png" → "https://mfunding.net/guides/cover.png". */
const absolute = (url: string) => (url.startsWith("/") ? `${SITE}${url}` : url);

export default function ResourceDetailPage() {
  useOSFonts();
  const { slug } = useParams<{ slug: string }>();
  // The static copy of an article is built with the published post (public data);
  // start from it so the first paint matches, then refresh as before.
  const seed = getPrerenderData()?.posts?.find((p) => p.slug === slug) ?? null;
  const [post, setPost] = useState<BlogPost | null>(seed);
  const [loading, setLoading] = useState(!seed);

  useEffect(() => {
    if (!slug) return;
    getPostBySlug(slug).then(setPost).catch(() => setPost(null)).finally(() => setLoading(false));
  }, [slug]);

  // Read from the same body the page prints, so the structured data never says
  // anything the visitor cannot see.
  const body = post?.body ?? "";
  const faqs = useMemo(() => extractFaqs(body), [body]);
  const links = useMemo(() => bodyLinks(body), [body]);
  const hasOwnNextStep = links.some((l) => OWN_NEXT_STEP.test(l));
  const chips = EXPLORE.filter((c) => !links.includes(c.to));
  // Same rule as pictures in the body: a same-site path or https, else no cover.
  const cover = safeImageUrl(post?.cover_image_url);

  return (
    <div className="os-root">
      <style>{OS_CSS}</style>
      <style>{CSS}</style>
      <ScrollToTop />
      <OSNav />

      <main className="osart-main">
        <div className="os-container">
          <Link to="/resources" className="osart-back os-mono">← ALL RESOURCES</Link>

          {loading ? (
            <p className="osart-note os-mono">Loading…</p>
          ) : !post || !post.published ? (
            <p className="osart-note os-mono">Article not found.</p>
          ) : (
            <article className="osart">
              <SEO
                title={post.title}
                description={post.excerpt ?? post.title}
                canonical={`https://mfunding.net/resources/${post.slug}`}
                ogType="article"
                ogImage={cover ? absolute(cover) : undefined}
                structuredData={[
                  generateArticleSchema({
                    title: post.title,
                    description: post.excerpt ?? "",
                    url: `https://mfunding.net/resources/${post.slug}`,
                    image: cover ? absolute(cover) : "https://mfunding.net/og-image.jpg",
                    datePublished: post.published_at ?? post.created_at,
                    author: post.author ?? "Momentum Funding",
                  }),
                  ...(faqs.length ? [generateFAQSchema(faqs)] : []),
                ]}
              />

              <header className="osart-head">
                <span className="osart-cat os-mono">{post.category}</span>
                <h1 className="osart-title">{post.title}</h1>
                <div className="osart-byline os-mono">
                  {post.author && <span>{post.author}</span>}
                  {post.author && post.published_at && <span className="osart-dot" aria-hidden>·</span>}
                  {post.published_at && <span>{new Date(post.published_at).toLocaleDateString()}</span>}
                </div>
              </header>

              {cover && (
                <figure className="osart-cover">
                  {/* The cover repeats the title printed just above it, so it is decorative here. */}
                  <img src={cover} alt="" width={1200} height={630} decoding="async" />
                </figure>
              )}

              <ArticleBody body={post.body} />

              {/* Internal links — every article funnels to money pages (topic-cluster linking) */}
              <aside className="osart-explore">
                <span className="osart-explore-eyebrow os-mono"><span className="osart-eyedot" />EXPLORE FUNDING OPTIONS</span>
                <div className="osart-chips">
                  {chips.map((c) => (
                    <Link key={c.to} to={c.to} className="osart-chip">{c.label}</Link>
                  ))}
                </div>
                {!hasOwnNextStep && (
                  <Link to="/apply" className="osart-cta">Apply for funding <span aria-hidden>→</span></Link>
                )}
              </aside>
            </article>
          )}
        </div>
      </main>

      <OSFooter />
    </div>
  );
}

const CSS = `
.osart-main{background:var(--ink);padding:44px 0 96px;min-height:60vh}
.osart-back{
  display:inline-block;font-size:12px;letter-spacing:.14em;color:var(--muted);
  text-decoration:none;transition:color .15s;
}
.osart-back:hover{color:var(--go-text)}
.osart-note{color:var(--muted);margin-top:32px;font-size:13px;letter-spacing:.06em}

/* narrow reading column */
.osart{max-width:720px;margin:0 auto}
.osart-head{margin-top:34px}
.osart-cat{
  display:inline-block;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--go-text);
  border:1px solid var(--hair);border-radius:999px;padding:5px 13px;
}
.osart-title{
  font-family:'Anton','Anton Fallback',sans-serif;font-weight:400;text-transform:uppercase;letter-spacing:.006em;
  line-height:.98;font-size:clamp(30px,5vw,50px);color:var(--tx);margin:18px 0 0;
}
.osart-byline{margin-top:18px;font-size:12.5px;letter-spacing:.06em;color:var(--faint);display:flex;gap:9px;align-items:center}
.osart-dot{color:var(--go-text)}

.osart-cover{margin:30px 0 0;border:1px solid var(--hair);border-radius:16px;overflow:hidden;background:var(--panel2)}
.osart-cover img{width:100%;height:auto;aspect-ratio:1200/630;object-fit:cover;display:block}

/* long-form body — Markdown rendered as real elements (ArticleBody) on a calm reading measure */
.osart-body{
  margin-top:38px;
  font-family:'Inter','Inter Fallback',sans-serif;font-size:18px;line-height:1.75;color:var(--lede);
  letter-spacing:.002em;overflow-wrap:break-word;
}
.osart-body > :first-child{margin-top:0}
.osart-body p{margin:0 0 1.15em}
/* the opening paragraph is the short answer: set it apart as the key point */
.osart-body > p:first-child{
  font-size:1.12em;line-height:1.62;color:var(--tx);
  background:var(--panel);border:1px solid var(--hair);border-left:4px solid var(--go);
  border-radius:4px 14px 14px 4px;padding:20px 22px 20px 22px;margin-bottom:1.5em;
}
.osart-body strong{color:var(--tx);font-weight:600}
.osart-body em{font-style:italic}
.osart-body a{color:var(--go-text);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.osart-body a:hover{text-decoration-thickness:2px}
.osart-h2{
  font-family:'Anton','Anton Fallback',sans-serif;font-weight:400;text-transform:uppercase;letter-spacing:.01em;
  font-size:clamp(23px,3.2vw,30px);line-height:1.08;color:var(--tx);
  margin:2.3em 0 .75em;padding-top:1.15em;border-top:1px solid var(--hair);position:relative;
}
/* a short green rule marks the start of each section */
.osart-h2::before{content:"";position:absolute;left:0;top:-1px;width:44px;height:3px;background:var(--go)}
.osart-h3{font-size:20px;font-weight:700;line-height:1.3;color:var(--tx);margin:1.7em 0 .5em}
.osart-h4{font-size:17px;font-weight:700;line-height:1.35;color:var(--tx);margin:1.5em 0 .4em}
.osart-body ul,.osart-body ol{margin:0 0 1.15em;padding-left:1.35em}
.osart-body ul{list-style:disc}
.osart-body ol{list-style:decimal}
.osart-body li{margin:.4em 0;padding-left:.15em}
.osart-body li::marker{color:var(--go-text)}
.osart-body li > p{margin:0 0 .5em}
.osart-body li > ul,.osart-body li > ol{margin:.3em 0 .3em}
/* checklist ("- [ ] item"): a drawn box in place of the bullet */
.osart-body ul.contains-task-list{
  list-style:none;padding:6px 20px;background:var(--panel);border:1px solid var(--hair);border-radius:14px;
}
.osart-body li.task-list-item{position:relative;padding:.72em 0 .72em 2em;margin:0;border-bottom:1px solid var(--hair2)}
.osart-body li.task-list-item:last-child{border-bottom:0}
.osart-box{
  position:absolute;left:0;top:1.02em;width:1.15em;height:1.15em;box-sizing:border-box;
  border:2px solid var(--go-text);border-radius:5px;background:transparent;
}
.osart-box-on{background:var(--go)}
.osart-body blockquote{margin:0 0 1.15em;padding:.1em 0 .1em 1.1em;border-left:3px solid var(--go-text);color:var(--tx)}
.osart-body hr{border:0;border-top:1px solid var(--hair);margin:2.2em 0}
.osart-body code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88em;background:var(--panel2);border:1px solid var(--hair);border-radius:5px;padding:.1em .35em}
.osart-body pre{margin:0 0 1.15em;padding:14px 16px;overflow-x:auto;background:var(--panel2);border:1px solid var(--hair);border-radius:10px}
.osart-body pre code{background:none;border:0;padding:0}
/* pictures: the size comes from the file name, so the space is kept before the picture loads */
.osart-figure{margin:1.9em auto 2em;padding:0}
.osart-img{width:100%;max-width:100%;height:auto;display:block;border-radius:16px}
.osart-img-inline{display:inline-block;max-width:100%;height:auto;vertical-align:middle}
.osart-img-box{aspect-ratio:3/2;object-fit:contain;background:var(--panel2);border:1px solid var(--hair)}
.osart-figure .osart-img{box-shadow:0 18px 44px -22px var(--shadow)}
.osart-caption{margin-top:.75em;font-size:14.5px;line-height:1.5;color:var(--muted);text-align:center}
/* tables scroll sideways in their own box on a phone */
.osart-tablewrap{margin:.4em 0 1.6em;overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--hair);border-radius:14px;background:var(--panel)}
.osart-table{width:100%;min-width:560px;border-collapse:collapse;font-size:15.5px;line-height:1.5}
.osart-table th,.osart-table td{padding:13px 16px;text-align:left;vertical-align:top;border-bottom:1px solid var(--hair)}
.osart-table th{
  font-family:'Space Mono','Space Mono Fallback',monospace;font-weight:700;color:var(--go-text);background:var(--panel2);
  font-size:12px;letter-spacing:.1em;text-transform:uppercase;border-bottom:2px solid var(--go);white-space:nowrap;
}
.osart-table tbody tr:nth-child(even) td{background:var(--hair2)}
.osart-table tbody tr:last-child td{border-bottom:0}
.osart-table td:first-child{color:var(--tx);font-weight:700;min-width:9.5em}

/* explore aside */
.osart-explore{margin-top:56px;padding-top:34px;border-top:1px solid var(--hair)}
.osart-explore-eyebrow{
  font-size:12px;letter-spacing:.16em;color:var(--muted);text-transform:uppercase;
  display:inline-flex;align-items:center;gap:10px;
}
.osart-eyedot{width:8px;height:8px;border-radius:9px;background:var(--go);box-shadow:0 0 0 4px rgba(22,217,146,.16)}
.osart-chips{margin-top:20px;display:flex;flex-wrap:wrap;gap:12px}
.osart-chip{
  font-size:13.5px;font-weight:500;color:var(--tx);text-decoration:none;
  border:1px solid var(--hair);border-radius:999px;padding:9px 17px;
  transition:border-color .15s,color .15s,background .15s;
}
.osart-chip:hover{border-color:var(--go-text);color:var(--go-text);background:rgba(22,217,146,.06)}
.osart-cta{
  display:inline-flex;align-items:center;gap:10px;margin-top:28px;
  background:var(--go);color:var(--on-green);font-weight:700;font-size:15px;
  padding:14px 26px;border-radius:10px;text-decoration:none;
  box-shadow:0 10px 30px -8px rgba(22,217,146,.5);transition:transform .15s,box-shadow .15s;
}
.osart-cta:hover{transform:translateY(-2px);box-shadow:0 16px 40px -10px rgba(22,217,146,.6)}

@media (max-width:820px){
  .osart-body{font-size:17px}
  .osart-table{font-size:14.5px}
  .osart-body > p:first-child{font-size:1.05em;padding:16px 16px 16px 18px}
  .osart-body ul.contains-task-list{padding:4px 16px}
  /* on a phone the picture runs to the edges of the column's padding, so its text stays readable */
  .osart-figure{margin-left:-12px;margin-right:-12px}
}
@media (prefers-reduced-motion:reduce){
  .osart-cta:hover{transform:none}
}
`;
