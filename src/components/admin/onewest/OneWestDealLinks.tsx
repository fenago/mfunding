// 1 West partner links for ONE deal — the tracked application link (and the
// co-branded page link) with tracking_id = the deal number, a copy button and
// a QR code for that exact link.
//
// Mounted on the deal page's Submissions tab. It builds text and pictures
// only: it sends nothing, writes nothing, and decides nothing about whether
// this merchant may be sent the link — Product Fit owns the state gate.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ONE_WEST_CHANNELS,
  ONE_WEST_UTM_SOURCE,
  buildOneWestLink,
  validateTrackingValue,
  type OneWestChannel,
  type OneWestLinkKind,
  type OneWestPartnerConfig,
} from "@/lib/oneWestLinks";
import { ConfigProblem, ConfigSourceChip, OneWestLinkCard, OneWestSays, OwFold } from "./OneWestLinkCard";
import { OW } from "./owStyles";
import { COBRANDED_MENU_WARNING, ONE_WEST_LINK_DESCRIPTIONS } from "./oneWestPortalFacts";
import { useOneWestPartnerConfig } from "./useOneWestPartnerConfig";

export interface OneWestDealLinksProps {
  dealNumber: string | null;
  /** campaigns.code for the deal's campaign, when it has one. */
  campaignCode: string | null;
  /** True when the deal is attached to a campaign at all (deals.campaign_id). */
  hasCampaign: boolean;
  /** The merchant's state as the app holds it (customers.address_state). */
  merchantState: string | null;
}

export default function OneWestDealLinks({ dealNumber, campaignCode, hasCampaign, merchantState }: OneWestDealLinksProps) {
  const read = useOneWestPartnerConfig();
  const [channel, setChannel] = useState<OneWestChannel>("email");

  const trackingId = dealNumber?.trim() || null;
  const campaign = campaignCode?.trim() || null;
  // A campaign code that breaks 1 West's rules is left OFF the link and the
  // reason is shown — never rewritten into something that would pass.
  const campaignProblem = campaign ? validateTrackingValue(campaign) : null;

  return (
    <OwFold
      title="1 West partner links for this merchant"
      meta={
        <>
          {trackingId ? (
            <span className={`${OW.chip} ${OW.chipGreen}`}>tracking ID {trackingId}</span>
          ) : (
            <span className={`${OW.chip} ${OW.chipAmber}`}>⚠ no deal number</span>
          )}
          {campaign && !campaignProblem ? (
            <span className={`${OW.chip} ${OW.chipGray}`}>campaign {campaign}</span>
          ) : hasCampaign ? (
            <span className={`${OW.chip} ${OW.chipAmber}`}>⚠ campaign code not on link</span>
          ) : (
            <span className={`${OW.chip} ${OW.chipGray}`}>no campaign</span>
          )}
          {read ? <ConfigSourceChip read={read} /> : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div>
          <div className={`text-sm font-bold ${OW.ink}`}>Send the link that goes straight to the application.</div>
          <ul className={`mt-1 list-disc pl-5 text-[13px] leading-snug ${OW.soft}`}>
            <li>
              <b className={OW.ink}>What it is for:</b> the merchant applies with 1 West on their own, and the link credits them to
              us. <OneWestSays text={ONE_WEST_LINK_DESCRIPTIONS.application} />
            </li>
            <li>
              <b className={OW.ink}>The tracking ID is how this deal shows on 1 West's Deals list.</b> We set it to the deal
              number{trackingId ? (
                <>
                  , so you can search for <span className="font-mono">{trackingId}</span> there
                </>
              ) : null}
              .
            </li>
            <li>
              <b className={OW.ink}>The QR code is for this exact tracked link.</b> 1 West's own QR codes only cover the plain
              links.
            </li>
            <li>
              <b className={OW.ink}>Not known:</b> the portal does not say which commission tier a merchant who applies through a
              link falls under. See the open questions on the 1 West playbook tab.
            </li>
          </ul>
        </div>

        {/* Guard rails — visible, not buried. */}
        <div className={OW.noteAmber}>
          <b>Sending either link is offering to obtain financing for this merchant.</b>{" "}
          {merchantState ? (
            <>
              Merchant state on file: <b>{merchantState}</b>.{" "}
            </>
          ) : (
            <>No merchant state on file. </>
          )}
          Check the state registration status in{" "}
          <Link to="/admin/product-fit" className="font-semibold underline">
            Product Fit
          </Link>{" "}
          before sending.
        </div>

        {!read ? (
          <div className={OW.noteGray}>Reading the 1 West links from settings…</div>
        ) : (
          <>
            <ConfigProblem read={read} />
            {read.config ? (
              <Links
                config={read.config}
                trackingId={trackingId}
                campaign={campaignProblem ? null : campaign}
                campaignRaw={campaign}
                campaignProblem={campaignProblem}
                campaignMissing={hasCampaign && !campaign}
                channel={channel}
                onChannel={setChannel}
              />
            ) : null}
          </>
        )}
      </div>
    </OwFold>
  );
}

function Links({
  config,
  trackingId,
  campaign,
  campaignRaw,
  campaignProblem,
  campaignMissing,
  channel,
  onChannel,
}: {
  config: OneWestPartnerConfig;
  trackingId: string | null;
  campaign: string | null;
  campaignRaw: string | null;
  campaignProblem: string | null;
  campaignMissing: boolean;
  channel: OneWestChannel;
  onChannel: (c: OneWestChannel) => void;
}) {
  const [showCobranded, setShowCobranded] = useState(false);

  const build = useMemo(
    () => (link: OneWestLinkKind) =>
      buildOneWestLink(config, {
        link,
        trackingId,
        utmSource: ONE_WEST_UTM_SOURCE,
        utmMedium: channel,
        utmCampaign: campaign,
      }),
    [config, trackingId, campaign, channel],
  );
  const application = build("application");
  const cobranded = build("cobranded");
  const stem = (kind: string) => `1west-${kind}-${trackingId ?? "untracked"}-${channel}`;

  return (
    <>
      <div>
        <div className={OW.label}>How will the merchant get it?</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="How will the merchant get the link">
          {ONE_WEST_CHANNELS.map((c) => {
            const on = c.value === channel;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChannel(c.value)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer ${
                  on
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : "border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200 hover:border-emerald-500"
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>
        <div className={`mt-1 text-xs ${OW.faint}`}>
          Sets <span className="font-mono">utm_medium={channel}</span> (and <span className="font-mono">utm_source={ONE_WEST_UTM_SOURCE}</span>
          ). Printing or showing the QR code? Pick <b>QR code</b> so the scan is recorded as one. Text message is not offered:
          company SMS is off.
        </div>
      </div>

      {!trackingId ? (
        <div className={OW.noteAmber}>
          <b>This deal has no deal number, so the links below carry no tracking ID.</b> The merchant is still credited to us by
          the partner ID, but you will not be able to search for this deal on 1 West's Deals list.
        </div>
      ) : null}
      {campaignProblem ? (
        <div className={OW.noteAmber}>
          <b>Campaign code left off the link.</b> “{campaignRaw}” cannot go in a 1 West link: {campaignProblem}
        </div>
      ) : null}

      {campaignMissing ? (
        <div className={OW.noteAmber}>
          <b>This deal is on a campaign, but no campaign code was found for it</b> (the campaign has no code, or the campaign
          list did not load). <span className="font-mono">utm_campaign</span> is left off the links below.
        </div>
      ) : null}

      {application.ok ? (
        <OneWestLinkCard
          heading="Application link (tracked)"
          badge={<span className={`${OW.chip} ${OW.chipGreen}`}>recommended · send this one</span>}
          url={application.url}
          fileStem={stem("application")}
        />
      ) : (
        <BuildErrors title="No application link was built." errors={application.errors} />
      )}

      <div>
        <button
          type="button"
          aria-expanded={showCobranded}
          onClick={() => setShowCobranded((s) => !s)}
          className={`bg-transparent text-xs font-semibold underline cursor-pointer ${OW.soft}`}
        >
          {showCobranded ? "Hide the co-branded page link" : "Show the co-branded page link (not recommended)"}
        </button>
      </div>

      {showCobranded ? (
        cobranded.ok ? (
          <OneWestLinkCard
            heading="Co-branded page link (tracked)"
            badge={<span className={`${OW.chip} ${OW.chipAmber}`}>⚠ can lose our partner ID</span>}
            url={cobranded.url}
            fileStem={stem("cobranded")}
          >
            <div className={OW.noteAmber}>
              <b>{COBRANDED_MENU_WARNING}</b>
            </div>
            <div className={OW.noteGray}>
              1 West's co-branded page calls every product a “loan type”, including working capital. That is 1 West's wording on
              1 West's page, not ours. The application link above skips that page.
            </div>
          </OneWestLinkCard>
        ) : (
          <BuildErrors title="No co-branded link was built." errors={cobranded.errors} />
        )
      ) : null}
    </>
  );
}

function BuildErrors({ title, errors }: { title: string; errors: { field: string; reason: string }[] }) {
  return (
    <div className={OW.noteRed}>
      <b>{title}</b>
      <ul className="mt-1 list-disc pl-5">
        {errors.map((e) => (
          <li key={`${e.field}:${e.reason}`}>
            <span className="font-mono">{e.field}</span>: {e.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
