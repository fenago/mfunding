// "1 West partner resources" — what 1 West's partner portal gives us, in one
// panel: the two plain links (copy + QR), the tracking rules, 1 West's lead
// statuses and deal stages, and what nobody has answered yet.
//
// Mounted on the 1 West playbook tab (/admin/cheat-sheet → 1 West) and on the
// 1 West funder record. It carries NO agreement or paper state and no
// credentials — only what the portal's Resources and Glossary pages say.
//
// Attribution rule: 1 West's sentences are quoted and labelled "1 West says".
// Anything unlabelled is ours.
import type { ReactNode } from "react";
import { plainOneWestLink } from "@/lib/oneWestLinks";
import { ConfigProblem, ConfigSourceChip, OneWestLinkCard, OneWestSays, OwFold } from "./OneWestLinkCard";
import { OW } from "./owStyles";
import {
  COBRANDED_MENU_WARNING,
  ONE_WEST_DEAL_STAGES,
  ONE_WEST_LEAD_STATUSES,
  ONE_WEST_LINK_DESCRIPTIONS,
  ONE_WEST_OPEN_QUESTIONS,
  ONE_WEST_PORTAL_READ_ON,
  ONE_WEST_TRACKING_RULES,
  ONE_WEST_UTM_MEANINGS,
} from "./oneWestPortalFacts";
import { useOneWestPartnerConfig } from "./useOneWestPartnerConfig";

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className={`mb-1.5 ${OW.label}`}>{title}</div>
      {children}
    </div>
  );
}

function Glossary({ items }: { items: { name: string; says: string }[] }) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((it) => (
        <div key={`${it.name}:${it.says.length}`} className="text-[13px] leading-snug">
          <b className={OW.ink}>{it.name}</b> <span className={`italic ${OW.soft}`}>“{it.says}”</span>
        </div>
      ))}
    </div>
  );
}

export default function OneWestPartnerResources() {
  const read = useOneWestPartnerConfig();
  const application = read?.config ? plainOneWestLink(read.config, "application") : null;
  const cobranded = read?.config ? plainOneWestLink(read.config, "cobranded") : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`text-sm font-bold ${OW.ink}`}>Send merchants the link that goes straight to the application.</span>
        {read ? <ConfigSourceChip read={read} /> : null}
      </div>
      <ul className={`-mt-2 list-disc pl-5 text-[13px] leading-snug ${OW.soft}`}>
        <li>
          <b className={OW.ink}>For one merchant:</b> open the deal → Submissions tab → “1 West partner links for this
          merchant”. That link carries the deal number as its tracking ID.
        </li>
        <li>
          <b className={OW.ink}>The links here are the plain ones</b>, with no tracking ID: for a flyer, a signature line or a
          general handout.
        </li>
        <li>
          <b className={OW.ink}>Sending either link is offering to obtain financing.</b> Check the state registration status in
          Product Fit before sending.
        </li>
      </ul>

      {/* ── the two links ── */}
      {!read ? (
        <div className={OW.noteGray}>Reading the 1 West links from settings…</div>
      ) : (
        <>
          <ConfigProblem read={read} />
          {application?.ok ? (
            <OneWestLinkCard
              heading="Client Trackable Application"
              badge={<span className={`${OW.chip} ${OW.chipGreen}`}>recommended · the default</span>}
              url={application.url}
              fileStem="1west-application-plain"
            >
              <div className="text-[13px] leading-snug">
                <OneWestSays text={ONE_WEST_LINK_DESCRIPTIONS.application} />
              </div>
            </OneWestLinkCard>
          ) : null}
          {cobranded?.ok ? (
            <OneWestLinkCard
              heading="Co-branded Landing Page"
              badge={<span className={`${OW.chip} ${OW.chipAmber}`}>⚠ can lose our partner ID</span>}
              url={cobranded.url}
              fileStem="1west-cobranded-plain"
            >
              <div className="text-[13px] leading-snug">
                <OneWestSays text={ONE_WEST_LINK_DESCRIPTIONS.cobranded} />
              </div>
              <div className={OW.noteAmber}>
                <b>{COBRANDED_MENU_WARNING}</b>
              </div>
              <div className={OW.noteGray}>
                1 West's co-branded page calls every product a “loan type”, including working capital. That is 1 West's wording
                on 1 West's page, not ours: we never call an advance a loan. The application link skips that page.
              </div>
            </OneWestLinkCard>
          ) : null}
        </>
      )}

      {/* ── who talks to the merchant ── */}
      <Block title="After the merchant applies, 1 West works them directly">
        <ul className={`list-disc pl-5 text-[13px] leading-snug ${OW.soft}`}>
          <li>
            <b className={OW.ink}>1 West contacts the customer.</b>{" "}
            <OneWestSays text={ONE_WEST_LEAD_STATUSES[0].says} />
          </li>
          <li>
            <b className={OW.ink}>1 West presents the offer.</b>{" "}
            <OneWestSays text={ONE_WEST_DEAL_STAGES.find((s) => s.name === "Pitched")?.says ?? ""} />
          </li>
          <li>
            <b className={OW.ink}>Tell the merchant to expect it</b>, so a call, email or text from 1 West is not a surprise.
          </li>
        </ul>
      </Block>

      {/* ── tracking rules ── */}
      <OwFold
        title="Tracking rules"
        meta={<span className={`${OW.chip} ${OW.chipGray}`}>{ONE_WEST_TRACKING_RULES.length} rules · the app's link builder enforces them</span>}
      >
        <div className="flex flex-col gap-2">
          {ONE_WEST_TRACKING_RULES.map((r) => (
            <div key={r.rule} className="flex items-start gap-2 text-[13px] leading-snug">
              <span className="font-bold text-emerald-700 dark:text-emerald-300">✓</span>
              <div>
                <b className={OW.ink}>{r.rule}.</b> <OneWestSays text={r.says} />
              </div>
            </div>
          ))}
          <div className={`mt-1 text-[13px] leading-snug ${OW.soft}`}>
            <b className={OW.ink}>Ours:</b> the app only ever writes <span className="font-mono">tracking_id</span> (1 West also
            accepts <span className="font-mono">tid</span>; we do not use it), sets it to the deal number, and refuses a value that
            looks like an email address, a phone number or an account number.
          </div>
          <div className={`mt-1 ${OW.label}`}>The utm_ parameters</div>
          {ONE_WEST_UTM_MEANINGS.map((u) => (
            <div key={u.name} className="text-[13px] leading-snug">
              <span className={`font-mono font-bold ${OW.ink}`}>{u.name}</span> <span className={`italic ${OW.soft}`}>“{u.says}”</span>
            </div>
          ))}
        </div>
      </OwFold>

      {/* ── glossary ── */}
      <OwFold
        title="1 West's lead statuses"
        meta={<span className={`${OW.chip} ${OW.chipGray}`}>{ONE_WEST_LEAD_STATUSES.length} statuses · 1 West says</span>}
      >
        <Glossary items={ONE_WEST_LEAD_STATUSES} />
      </OwFold>
      <OwFold
        title="1 West's deal stages"
        meta={<span className={`${OW.chip} ${OW.chipGray}`}>{ONE_WEST_DEAL_STAGES.length} stages · 1 West says</span>}
      >
        <Glossary items={ONE_WEST_DEAL_STAGES} />
      </OwFold>

      {/* ── open questions ── */}
      <Block title={`Open questions (${ONE_WEST_OPEN_QUESTIONS.length}) — not answered anywhere in the portal`}>
        <ul className={`list-disc pl-5 text-[13px] leading-snug ${OW.soft}`}>
          {ONE_WEST_OPEN_QUESTIONS.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      </Block>

      <div className={`text-xs ${OW.faint}`}>
        Quoted wording read in 1 West's partner portal (Resources and Glossary) on {ONE_WEST_PORTAL_READ_ON}. Lines without a
        “1 West says” label or quotation marks are ours.
      </div>
    </div>
  );
}
