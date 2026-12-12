# Partner Cold-Email Sequences — Instantly (DRAFT)

**Status:** DRAFT copy, 2026-12-12. Nothing has been created in Instantly or GHL. No leads uploaded, no sends, no test sends.
**Separate from the merchant campaign** (`docs/campaigns/momentum-micro-bitty.md`). Partner campaigns never share a campaign, lead list or sending pool with merchant campaigns.
**Terms must match** mfunding.net/partners and `docs/partners/PARTNER_PROGRAM.md`.

## Launch blockers (all must be closed before any partner campaign goes live)

1. **Mailing address.** Every footer holds `[ADDRESS — owner to supply]`. CAN-SPAM requires a valid physical postal address.
2. **Opt-out.** Insert Instantly's unsubscribe link in each step's footer in the editor (the API token is undocumented — same issue as the merchant campaign), keep the List-Unsubscribe header on, and keep the reply-"stop" line. Someone must honor opt-outs within 10 business days.
3. **Partner agreement.** The emails say there is a referral fee. Do not run a Path B sequence (d, e) until counsel has answered the CPA, SBA and licensing questions in `PARTNER_AGREEMENT_TERM_SHEET.md`, and do not run any sequence until a counsel-approved agreement exists to send to the partners who say yes.
4. **Partner link.** `{{partnerLink}}` is not referenced in the copy below on purpose (no links in step 1). When someone replies "send it", the reply is handled by a person who sends the mfunding.net/partners link and the agreement.
5. **Sender-name variable.** Copy is signed `{{sendingAccountFirstName}}`. That variable is **not confirmed** in Instantly's API docs (same caveat as the merchant campaign). Confirm in the editor's Preview before launch.
6. **Instantly plan limits.** As read on 2026-11-16 the account was on **Instantly Growth with 1,000 uploaded contacts per month**, shared with the merchant campaign. The partner volume below needs more than that (see "Inbox allocation"). Owner decides: upgrade the plan or cap partner volume.
7. **Sequence (c) restructuring mention.** See the flag in sequence (c).

---

## Inbox allocation (recommendation)

Infrastructure per the owner's brief: 50 warmed Google inboxes across 10 domains, ~30 sends/inbox/day = ~1,500/day. (The 2026-11-16 campaign doc recorded 30 inboxes on 6 domains; the extra 20 inboxes / 4 domains were not verified by this draft. Confirm in Instantly before assigning.)

**Recommendation: dedicate 10 inboxes (2 domains × 5 inboxes) to partner outreach, ≈300 sends/day at full ramp. Use non-branded domains only. Keep getmfunding / trymfunding / workmfunding out of all cold partner sends.**

Why exclude the three MFunding-branded domains:
- **They carry the brand name.** If a cold campaign gets a domain flagged or blocklisted, the damage is to a name that looks like ours. A burned neutral domain is replaced quietly; a burned `getmfunding` domain is associated with MFunding in spam filters and in what a partner finds when they search us.
- **Partners are high-scrutiny recipients.** CPAs, bankers and brokers forward suspicious mail to IT and hit "report spam" more readily than merchants. That is exactly the risk you keep off branded domains.
- **The branded inboxes are more valuable for warm work.** After a partner replies, a person can continue the conversation from a branded inbox (or from mfunding.net itself). That hand-off is where looking like MFunding matters, and those messages carry no cold-send risk.
- The partner emails still say who we are: each is signed "Momentum Funding" with the legal entity in the footer, so nothing is hidden. Only the sending domain is neutral.
- Note: the merchant campaign currently sends from the three branded domains too. The same reasoning applies there; owner to decide whether to move them.

Ramp and caps:
| Week | Per inbox/day | Partner total/day |
|---|---|---|
| 1 | 10 | 100 |
| 2 | 20 | 200 |
| 3+ | 30 | 300 |

- Steady state at 300 emails/day with 4-step sequences ≈ **75 new contacts/day ≈ 1,500+ new contacts/month** (about 21 send days). That alone exceeds the 1,000-contact Growth limit recorded in November. If the plan isn't upgraded, cap partner new leads at a number the owner sets and split it across the 5 sequences.
- Run each sequence as its own campaign so replies and opt-outs are measurable per partner type.
- Settings to copy from the merchant campaign: text only, open and link tracking **off**, stop on reply, stop for company, List-Unsubscribe header on, bounce protection on, risky contacts off. Schedule Mon–Fri business hours; split by time zone if West-coast lists (Phoenix, Sacramento) are large.
- Verify every email before upload. (Instantly verification credits were at 0 in November; a 403 "No credits" was once misread as a rate limit. Check the balance first.)

---

## Copy rules (all sequences)

- **Path A (a, b, c): never "loan."** Use funding, working capital, advance. Also avoid "lender" and "borrower"; use "funder" and "business owner".
- **Path B (d, e):** lending language is fine.
- No guaranteed approval, no rates, no amounts promised, no "no credit check".
- No fake familiarity: no "following up on our call", no "as we discussed", no "Re:" or "Fwd:" subjects. Steps 2–4 have an empty subject so they thread under step 1 as real follow-ups to a real first email.
- No links in step 1. One ask per email.
- Variables use Instantly fallback syntax, e.g. `{{companyName | your company}}`. `{{city}}` must be populated for every lead in sequences that use it, or the line is cut.
- Every email ends with the footer below. Bodies are under 110 words before the footer (checked by script on 2026-12-12).

**Footer (every step):**
```
--
Agentic Voice Inc. d/b/a Momentum Funding (MFunding.net)
[ADDRESS — owner to supply]
Not a fit? Reply "stop" and I won't email you again.
```

---

## (a) Merchant-services / card-processing agents — Path A

**Step 1 — Day 0**
Subject A: `when a merchant asks you for cash`
Subject B: `{{firstName}}, a question about your merchants`

```
Hi {{firstName}},

When one of your merchants asks whether you can advance them cash against their card sales, what do you tell them today?

If the answer is "we don't do that," they usually find someone who does, and sometimes that someone wants their processing too.

We're a working-capital broker. You send the merchant; we handle the file and the funders and never touch the processing. You earn 1 point of the funded amount on every funded deal, plus 0.5 point on their renewals for 12 months.

Worth a 15-minute call to see if it fits your book?

{{sendingAccountFirstName}}
Momentum Funding
```

**Step 2 — Day 3** (empty subject)
```
Hi {{firstName}},

One more detail: we don't charge your merchant anything, and we don't charge you anything. Our fee comes from the funder, and yours comes out of ours, paid within 5 business days after we're paid.

You'd get a status update on every merchant you send, so you're never guessing.

If you'd like the partner details in writing, reply "send it" and I'll send the link.

{{sendingAccountFirstName}}
```

**Step 3 — Day 7** (empty subject)
```
Hi {{firstName}},

A simple way to think about it: the merchant who asks you for cash is the one most at risk of leaving.

Sending them to a partner who only does funding keeps you in the picture and earns you a fee if they're funded.

Open to a quick call this week or next?

{{sendingAccountFirstName}}
```

**Step 4 — Day 14** (empty subject)
```
Hi {{firstName}},

I'll stop here so I'm not cluttering your inbox.

If a merchant ever asks you for working capital, reply "send it" and I'll send the partner link. It'll be there whenever it's useful.

Thanks,
{{sendingAccountFirstName}}
```

---

## (b) Trucking dispatchers & freight-factoring companies — Path A

**Step 1 — Day 0**
Subject A: `when a carrier can't cover fuel or a repair`
Subject B: `{{firstName}}, quick question about your carriers`

```
Hi {{firstName}},

When a carrier you work with can't cover a repair, an insurance down payment or fuel before loads pay, what happens to the truck?

We're a working-capital broker for small fleets. You introduce the carrier, we handle the application and the funders. Factoring stays exactly where it is; this is for cash needs outside the invoices.

If they're funded, you earn 1 point of the funded amount, plus 0.5 point on renewals for 12 months.

Worth a 15-minute call?

{{sendingAccountFirstName}}
Momentum Funding
```

**Step 2 — Day 3** (empty subject)
```
Hi {{firstName}},

The short version of what we look at: a business bank account with a few months of deposits. Small amounts are fine; we have funders for advances as small as a few thousand dollars.

No cost to the carrier from us, no cost to you, and you'd see a status update on every file.

Reply "send it" and I'll send the partner details.

{{sendingAccountFirstName}}
```

**Step 3 — Day 7** (empty subject)
```
Hi {{firstName}},

A truck that's parked for a repair is a load you don't dispatch and a fee nobody earns.

If a carrier on your board hits that wall, we'd like to be the call you make. Open to a short call to see if it fits?

{{sendingAccountFirstName}}
```

**Step 4 — Day 14** (empty subject)
```
Hi {{firstName}},

Last note from me.

If a carrier ever needs working capital that factoring doesn't cover, reply "send it" and I'll send the partner link for your files.

Safe travels to your fleet,
{{sendingAccountFirstName}}
```

---

## (c) Other ISOs / brokers — declines & overflow — Path A

Line descriptions are taken from `.claude/agents/*-line.md` (source of truth: `src/components/admin/products/lines.ts`). No funder names in copy.

> **FLAG — debt restructuring.** The Debt Relief line's own rule (`RELIEF.warning`) says: *"Do not advertise this line on the Momentum brand."* A cold email signed Momentum Funding is arguably advertising it. Step 2 below has the restructuring sentence in square brackets. **Default: delete the bracketed sentence** and raise restructuring on the call instead. Keep it only if the owner rules that broker-to-broker email is not "advertising on the brand."

**Step 1 — Day 0**
Subject A: `files you can't place`
Subject B: `{{firstName}}, what happens to your declines?`

```
Hi {{firstName}},

Every shop has files that die in the CRM: too small, too new, too many positions.

We take those. We're a working-capital broker with funders for small advances ($2K to $100K), short trading history and imperfect statements, the files a clean-paper funder turns down.

Send us the decline and you're paid on what funds. Packaged files get a split we put in writing; a name and number earns 1 point of the funded amount.

Open to a 15-minute call to compare notes?

{{sendingAccountFirstName}}
Momentum Funding
```

**Step 2 — Day 3** (empty subject)
```
Hi {{firstName}},

What we can usually look at that others pass on:

- Small asks, a few thousand dollars and up
- A few months in business, or modest monthly deposits
- Positions and NSFs that knock a file out of the A/B lanes
[- Merchants already stacked who can't take another advance, through a restructuring partner]

Non-circumvention runs both ways and goes in the agreement.

Reply "send it" and I'll send the partner terms.

{{sendingAccountFirstName}}
```

**Step 3 — Day 7** (empty subject)
```
Hi {{firstName}},

You've already paid to acquire those declined files. Sending them to us is how they still earn something instead of nothing.

Worth a quick call this week?

{{sendingAccountFirstName}}
```

**Step 4 — Day 14** (empty subject)
```
Hi {{firstName}},

I'll leave it here.

If you end up with a stack of files you can't place, reply "send it" and I'll send our partner terms.

Good luck this quarter,
{{sendingAccountFirstName}}
```

---

## (d) CPAs & bookkeepers — Path B

> Counsel gate: CPA referral-fee ethics (AICPA + state boards) must be answered before launch. Copy is written so the fee is optional.

**Step 1 — Day 0**
Subject A: `financing for clients in {{city}}`
Subject B: `{{firstName}}, when a client needs a business loan`

```
Hi {{firstName}},

When a small-business client needs a term loan, a line of credit or equipment financing and their bank says no, where do you send them?

We're a business-financing broker serving owners in {{city}}. We place term loans, lines of credit, equipment financing and SBA loans with lenders, and we never charge your client a fee.

You'd stay in the loop on every file, and we can work from the financials you already prepare.

Open to a 15-minute call to see if this would help your clients?

{{sendingAccountFirstName}}
Momentum Funding
```

**Step 2 — Day 3** (empty subject)
```
Hi {{firstName}},

On compensation: we pay referral partners 0.5% of the funded amount on term, line of credit and equipment loans. If your professional rules or your firm's policy mean you'd rather not take a fee, or you'd need to disclose it to the client, that's completely fine. Many accountants refer without one.

Either way, there's no cost to your client from us.

Reply "send it" and I'll send the partner details.

{{sendingAccountFirstName}}
```

**Step 3 — Day 7** (empty subject)
```
Hi {{firstName}},

The timing we hear about most: year-end planning shows a cash gap, or a client wants to buy equipment or a building and doesn't know where to start.

If that's a conversation you have, a quick call might be worth it. Would next week work?

{{sendingAccountFirstName}}
```

**Step 4 — Day 14** (empty subject)
```
Hi {{firstName}},

I'll stop here.

If a client ever needs financing their bank won't provide, reply "send it" and I'll send our partner information to keep on file.

Thanks for your time,
{{sendingAccountFirstName}}
```

---

## (e) Business brokers & franchise consultants — Path B (SBA acquisition financing)

> Counsel gate: SBA agent-fee / Form 159 question must be answered before launch. Copy does not promise any fee on SBA loans.

**Step 1 — Day 0**
Subject A: `buyer financing for your {{city}} listings`
Subject B: `{{firstName}}, when a buyer's financing stalls`

```
Hi {{firstName}},

How many of your deals stall because the buyer's financing does?

We're a business-financing broker. We help buyers find acquisition financing, including SBA 7(a), as well as conventional term loans and equipment financing, and we work the file while you work the deal.

We don't charge your buyer anything, and you get status updates so you know where the financing stands.

Open to a 15-minute call to see if we'd be useful on your next buyer?

{{sendingAccountFirstName}}
Momentum Funding
```

**Step 2 — Day 3** (empty subject)
```
Hi {{firstName}},

What helps us move fast: the buyer's resume, personal financial statement, and the business's last three years of tax returns. You likely have most of the business side already.

On non-SBA loans we pay referral partners 0.5% of the funded amount. On SBA loans, any compensation follows SBA rules and is disclosed on the SBA's own form.

Reply "send it" and I'll send the partner details.

{{sendingAccountFirstName}}
```

**Step 3 — Day 7** (empty subject)
```
Hi {{firstName}},

A financing partner you can hand a buyer to on day one is one less thing that can kill a deal at the end.

If you have a buyer under LOI now, a quick call could be timely. Would this week or next work?

{{sendingAccountFirstName}}
```

**Step 4 — Day 14** (empty subject)
```
Hi {{firstName}},

Last note from me.

When you have a buyer who needs financing, reply "send it" and I'll send our partner details so they're ready.

All the best with your listings,
{{sendingAccountFirstName}}
```

---

## List building

Rules for every list:
- Respect each source's terms of use. Many directories (state CPA societies, association member lists) prohibit using them for marketing. Where they do, use the directory only to identify firms, and get contact data from a paid data provider that licenses it.
- Business emails only (role or named work addresses). No personal emails.
- Verify before upload; drop catch-alls and unknowns for the first campaign.
- Upload into one campaign per sequence; tag the source in a custom field so the scorecard can compare sources.
- Suppress existing partners, existing funders/lenders, and anyone who has opted out from any campaign.

Prices are not stated below: check each vendor's current pricing before buying.

| Sequence | Source | Free / paid | Notes and filters |
|---|---|---|---|
| (a) Merchant-services agents | Apollo, Vibe Prospecting (both connected to this workspace) | Paid (credits) | Titles: merchant services, payment consultant, ISO agent, agent/sales partner. Industry: financial services / payments. Company size 1–50 (independent agents, not the processors' HQ staff). |
| (a) | LinkedIn search | Free (manual) | Same titles, for identifying people; get emails from a paid provider. |
| (a) | Electronic Transactions Association (ETA) member listings | Free to browse (verify) | Company-level only; mostly larger ISOs. |
| (b) Dispatchers | Apollo / Vibe Prospecting | Paid | Titles: dispatcher, truck dispatcher, owner (dispatch service). Keywords: "dispatch service", "truck dispatching". Most independent dispatchers are **not** FMCSA-registered, so FMCSA data won't find them. |
| (b) Freight factoring | Apollo / Vibe Prospecting | Paid | Keywords: "freight factoring", "trucking factoring". Titles: owner, president, sales/business development. |
| (b) | International Factoring Association | Verify whether a public member directory exists | Use to identify firms, not as an email source. |
| (b) Truck insurance agents | Apollo / Vibe Prospecting | Paid | Keywords: "commercial truck insurance", "trucking insurance". Titles: agent, owner, producer. Check counsel question on insurance-agent referral fees before sending. |
| (b) Context: carriers by state | FMCSA Company Census / SAFER data | Free (public) | Use to rank which states/cities have the most small fleets, to choose which dispatcher and factoring markets to target first. Not for emailing carriers in this campaign. |
| (c) ISOs / brokers | Apollo / Vibe Prospecting | Paid | Keywords: "merchant cash advance", "business funding", "working capital". Titles: owner, ISO manager, funding manager. Exclude companies already in our `lenders` table. |
| (d) CPAs | State CPA society "find a CPA" directories: Indiana CPA Society, Arizona Society of CPAs, Ohio Society of CPAs, Virginia Society of CPAs, Greater Washington Society of CPAs, CalCPA, Florida Institute of CPAs | Free to browse; **check terms** | Identify firms serving small business. |
| (d) | State boards of accountancy licence lookups | Free (public) | Confirms licence status; usually no email. |
| (d) Bookkeepers | QuickBooks ProAdvisor and Xero advisor directories | Free to browse; check terms | Filter by city; small-business focus. |
| (d) | Apollo / Vibe Prospecting | Paid | Industry: accounting. Employees 1–20. Titles: owner, partner, managing partner, CPA. |
| (e) Business brokers | BizBuySell broker directory | Free to browse | Filter by state/city; active listing count is a good proxy for deal flow. |
| (e) | IBBA "find a business broker" | Free to browse | Members only; good quality signal. |
| (e) | State associations: Business Brokers of Florida (BBF), California Association of Business Brokers (CABB), Arizona Business Brokers Association (AzBBA); check for Indiana, Ohio and Virginia/DC equivalents | Free to browse (verify) | Identify brokers; get emails via paid provider if directory terms forbid marketing. |
| (e) Franchise consultants | IFPG, FranNet, The Entrepreneur's Source, Franchise Brokers Association (FBA) consultant locators | Free to browse (verify) | Many list consultants by territory. |
| (e) | Apollo / Vibe Prospecting | Paid | Titles: franchise consultant, franchise broker, franchise coach. |

### Targeting by market

Path A trucking (b) is national, but start with these states. Path B (d, e) targets these metros only. Use the data provider's metro or radius filter around the core city.

| Market | Metro filter | Priority (from CLAUDE.md) |
|---|---|---|
| Indianapolis, IN | Indianapolis metro (Marion, Hamilton, Hendricks, Johnson counties) | 1 |
| Phoenix / Scottsdale, AZ | Phoenix metro (Maricopa County) | 1 |
| Columbus / Cincinnati, OH | Columbus metro (Franklin, Delaware counties) + Cincinnati metro (Hamilton County) | 1 |
| Washington DC / Northern Virginia | DC + Fairfax, Loudoun, Arlington, Prince William | 2 |
| Sacramento, CA | Sacramento metro (Sacramento, Placer counties). **CA: counsel question on CFL / DFPI before any fee is paid on CA deals.** | 2 |
| South Florida | Miami-Dade, Broward, Palm Beach | 3 |

Suggested first wave: (b) trucking dispatchers + factoring, and (d) CPAs in Indianapolis, Phoenix and Columbus/Cincinnati, matching the starting focus in `PARTNER_PROGRAM.md`.
