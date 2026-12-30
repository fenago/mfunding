// Test kit for applicationLink.test.ts and applicationPage.test.ts: an in-memory
// stand-in for the Supabase client, a recording stand-in for fetch, and invented
// fixtures.
//
// EVERY PERSON AND BUSINESS HERE IS INVENTED. The repository is public. SSNs use
// the 900 area (never issued), the EIN uses prefix 00 (never issued), phones are
// 555-01xx (reserved for fiction), emails are example.com.

import { fieldsFor, STORED_PRODUCT_VALUE } from "./universalApp/definition.ts";
import type { FieldDef, UProduct } from "./universalApp/types.ts";
import type { GhlConfig } from "./ghl.ts";

export type Row = Record<string, unknown>;
export const SECRET = "test-only-secret-not-a-real-one";
export const CFG = { apiKey: "test-key", locationId: "loc_test" } as unknown as GhlConfig;
export const getCfg = () => Promise.resolve(CFG);
export const NOW = new Date("2026-12-29T15:00:00Z");
export const now = () => NOW;

export const IDS = {
  deal: "11111111-1111-4111-8111-111111111111",
  customer: "22222222-2222-4222-8222-222222222222",
  app: "33333333-3333-4333-8333-333333333333",
  link: "44444444-4444-4444-8444-444444444444",
  admin: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  closer: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  employee: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  merchantUser: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};

// The sensitive values, kept together so a test can assert none of them leaks.
export const SENSITIVE = {
  ssn: "900-55-1234", ssnDigits: "900551234",
  ein: "00-1234567", einDigits: "001234567",
  dob: "1980-04-09",
  routing: "000000123", account: "9990001112223",
  licence: "E9990001",
};

const OVERRIDES: Record<string, unknown> = {
  business_legal_name: "Juniper Test Bakery LLC",
  owner_first_name: "Avery", owner_last_name: "Example",
  owner_email: "avery@example.com", owner_phone: "(305) 555-0142",
  business_email: "hello@example.com", business_phone: "(305) 555-0143",
  owner_ssn: SENSITIVE.ssn, ein: SENSITIVE.ein, owner_dob: SENSITIVE.dob,
  business_start_date: "2019-03-01",
  amount_requested: 50000, monthly_revenue: 40000, time_in_business_months: 60,
  owner_ownership_pct: 100,
  business_state: "FL", owner_home_state: "FL", business_zip: "33101", owner_home_zip: "33101",
};

function sample(f: FieldDef): unknown {
  if (f.key in OVERRIDES) return OVERRIDES[f.key];
  switch (f.input) {
    case "select": return f.options?.[0] ?? "Other";
    case "date": return "2020-01-15";
    case "state": return "FL";
    case "phone": return "(305) 555-0144";
    case "email": return "someone@example.com";
    case "percent": return 100;
    case "number": case "money": return 1000;
    case "yesno": return true;
    default: return /_zip$/.test(f.key) ? "33101" : `Test ${f.label}`;
  }
}

function setStored(row: Row, storage: string, value: unknown) {
  const m = storage.match(/^mca_applications\.(\w+)(?:\[(\d+)\])?(?:\.(\w+))?$/);
  if (!m) return;
  if (m[2] === undefined && m[3] === undefined) { row[m[1]] = value; return; }
  // list / object columns are left for the tests that care (second owner, debt schedule)
}

/**
 * A complete application for a product: every line the Qualify, Send and Sign
 * steps ask for, filled. Bank details are deliberately NOT filled (they are
 * collected before funding) unless `withBank`.
 */
export function fullApp(product: UProduct = "advance", patch: Row = {}, opts: { withBank?: boolean } = {}): Row {
  const row: Row = {
    id: IDS.app, deal_id: IDS.deal, customer_id: IDS.customer,
    product_requested: STORED_PRODUCT_VALUE[product], product_confirmed_at: "2026-12-20T00:00:00Z",
    additional_owners: [], status: "draft",
  };
  for (const f of fieldsFor(product)) {
    if (f.requiredAt === "submit" || f.requiredAt === "fund") continue;
    if (f.key.startsWith("owner2_") || f.key === "product_requested") continue;
    if (f.storage) setStored(row, f.storage, sample(f));
    else if (f.key !== "broker_disclosure_ack") row[f.key] = sample(f);
  }
  if (opts.withBank) {
    row.bank_name = "Test Community Bank";
    row.bank_routing_number = SENSITIVE.routing;
    row.bank_account_number = SENSITIVE.account;
  }
  return { ...row, ...patch };
}

export const customerRow = (patch: Row = {}): Row => ({
  id: IDS.customer, first_name: "Avery", last_name: "Example", business_name: "Juniper Test Bakery LLC",
  email: "avery@example.com", phone: "(305) 555-0142", ghl_contact_id: "ct_1", ghl_contact_ids: ["ct_1"],
  do_not_contact: false, do_not_contact_reason: null, ...patch,
});
export const dealRow = (patch: Row = {}): Row => ({
  id: IDS.deal, customer_id: IDS.customer, ghl_contact_id: "ct_1", status: "qualifying", deal_type: "mca",
  application_sent_at: null, application_sent_by: null, created_at: "2026-12-01T00:00:00Z", ...patch,
});
export const linkRow = (patch: Row = {}): Row => ({
  id: IDS.link, application_id: IDS.app, deal_id: IDS.deal, customer_id: IDS.customer, created_by: IDS.admin,
  created_at: "2026-12-28T00:00:00Z", expires_at: "2027-01-11T00:00:00Z",
  sent_at: "2026-12-28T00:00:00Z", sent_to_email: "avery@example.com",
  first_opened_at: null, open_count: 0, completed_at: null, revoked_at: null, document_id: null, ghl_message_id: null,
  ...patch,
});

export function seed(over: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    profiles: [
      { id: IDS.admin, role: "admin" }, { id: IDS.closer, role: "closer" },
      { id: IDS.employee, role: "employee" }, { id: IDS.merchantUser, role: "user" },
    ],
    customers: [customerRow()], deals: [dealRow()], mca_applications: [fullApp()],
    application_links: [], activity_log: [], platform_settings: [], application_doc_sends: [],
    ...over,
  } as Record<string, Row[]>;
}

// ── The database stand-in ────────────────────────────────────────────────────
export interface StubOptions {
  /** "table:select" | "table:insert" | "table:update" → the error message to return. */
  fail?: Record<string, string>;
  rpc?: Record<string, (args: Row) => { data: unknown; error: { message: string } | null } | Promise<never>>;
  /** table → the column that is its primary key. A second insert of the same value is refused the way Postgres refuses it (23505). */
  unique?: Record<string, string>;
}
export interface Write { table: string; op: "insert" | "update" | "upsert"; values: Row; matched: number }
export interface StubDb {
  // deno-lint-ignore no-explicit-any
  from: (table: string) => any;
  rpc: (name: string, args: Row) => Promise<{ data: unknown; error: { message: string } | null }>;
  auth: { getUser: (token: string) => Promise<{ data: { user: { id: string } | null }; error: { message: string } | null }> };
  tables: Record<string, Row[]>;
  writes: Write[];
  reads: string[];
  rpcs: Array<{ name: string; args: Row }>;
}

export function stubDb(tablesIn: Record<string, Row[]>, opts: StubOptions = {}): StubDb {
  const tables: Record<string, Row[]> = structuredClone(tablesIn);
  const writes: Write[] = [];
  const reads: string[] = [];
  const rpcs: Array<{ name: string; args: Row }> = [];

  const from = (table: string) => {
    const st = {
      op: "select" as "select" | "insert" | "update" | "upsert",
      filters: [] as Array<(r: Row) => boolean>, values: null as Row | null,
      limit: null as number | null, order: null as { col: string; asc: boolean } | null,
    };
    const exec = (): { data: Row[] | null; error: { message: string } | null } => {
      const failure = opts.fail?.[`${table}:${st.op}`];
      if (failure) return { data: null, error: { message: failure } };
      const rows = (tables[table] ??= []);
      if (st.op === "select") {
        reads.push(table);
        let out = rows.filter((r) => st.filters.every((f) => f(r)));
        if (st.order) {
          const { col, asc } = st.order;
          out = [...out].sort((a, b) => (String(a[col] ?? "") < String(b[col] ?? "") ? -1 : 1) * (asc ? 1 : -1));
        }
        if (st.limit !== null) out = out.slice(0, st.limit);
        return { data: structuredClone(out), error: null };
      }
      if (st.op === "insert" || st.op === "upsert") {
        const key = opts.unique?.[table];
        if (st.op === "insert" && key && rows.some((r) => r[key] === (st.values ?? {})[key])) {
          return { data: null, error: { message: `duplicate key value violates unique constraint "${table}_pkey"`, code: "23505" } as { message: string } };
        }
        const row: Row = { id: crypto.randomUUID(), created_at: NOW.toISOString(), ...(st.values ?? {}) };
        rows.push(row);
        writes.push({ table, op: st.op, values: structuredClone(st.values ?? {}), matched: 1 });
        return { data: [structuredClone(row)], error: null };
      }
      const hit = rows.filter((r) => st.filters.every((f) => f(r)));
      for (const r of hit) Object.assign(r, structuredClone(st.values ?? {}));
      writes.push({ table, op: "update", values: structuredClone(st.values ?? {}), matched: hit.length });
      return { data: structuredClone(hit), error: null };
    };
    // deno-lint-ignore no-explicit-any
    const b: any = {
      select: () => b,
      insert: (v: Row) => { st.op = "insert"; st.values = v; return b; },
      upsert: (v: Row) => { st.op = "upsert"; st.values = v; return b; },
      update: (v: Row) => { st.op = "update"; st.values = v; return b; },
      eq: (c: string, v: unknown) => { st.filters.push((r) => r[c] === v); return b; },
      neq: (c: string, v: unknown) => { st.filters.push((r) => r[c] !== v); return b; },
      gt: (c: string, v: unknown) => { st.filters.push((r) => String(r[c] ?? "") > String(v)); return b; },
      gte: (c: string, v: unknown) => { st.filters.push((r) => String(r[c] ?? "") >= String(v)); return b; },
      lt: (c: string, v: unknown) => { st.filters.push((r) => typeof v === "number" ? Number(r[c] ?? 0) < v : String(r[c] ?? "") < String(v)); return b; },
      lte: (c: string, v: unknown) => { st.filters.push((r) => String(r[c] ?? "") <= String(v)); return b; },
      in: (c: string, v: unknown[]) => { st.filters.push((r) => v.includes(r[c])); return b; },
      is: (c: string, v: unknown) => { st.filters.push((r) => (r[c] ?? null) === v); return b; },
      not: (c: string, op: string, v: string) => {
        if (op === "in") {
          const list = v.replace(/^\(|\)$/g, "").split(",").map((x) => x.trim());
          st.filters.push((r) => !list.includes(String(r[c])));
        }
        return b;
      },
      order: (col: string, o?: { ascending?: boolean }) => { st.order = { col, asc: o?.ascending !== false }; return b; },
      limit: (n: number) => { st.limit = n; return b; },
      maybeSingle: () => { const r = exec(); return Promise.resolve({ data: r.data ? r.data[0] ?? null : null, error: r.error }); },
      single: () => {
        const r = exec();
        if (!r.error && !(r.data ?? []).length) return Promise.resolve({ data: null, error: { message: "no rows" } });
        return Promise.resolve({ data: r.data ? r.data[0] : null, error: r.error });
      },
      // deno-lint-ignore no-explicit-any
      then: (res: any, rej: any) => Promise.resolve(exec()).then(res, rej),
    };
    return b;
  };

  const rpcDefaults: Record<string, (a: Row) => { data: unknown; error: null }> = {
    intake_rate_check: () => ({ data: { allowed: true, reason: null, retry_after_seconds: 0 }, error: null }),
    is_processor: () => ({ data: false, error: null }),
    closer_owns_deal: () => ({ data: false, error: null }),
    customer_add_ghl_contact: () => ({ data: null, error: null }),
  };

  return {
    from, tables, writes, reads, rpcs,
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      const h = opts.rpc?.[name] ?? rpcDefaults[name];
      return h ? await h(args) : { data: null, error: { message: `unexpected rpc ${name}` } };
    },
    auth: {
      // The bearer token IS the user id in these tests.
      getUser: (token) => Promise.resolve(
        tables.profiles?.some((p) => p.id === token)
          ? { data: { user: { id: token } }, error: null }
          : { data: { user: null }, error: { message: "bad token" } },
      ),
    },
  };
}

// ── The fetch stand-in (GoHighLevel) ─────────────────────────────────────────
export interface Call { method: string; path: string; body: Row | null }
type Route = [RegExp, (c: Call) => { status?: number; body?: unknown }];

/**
 * Replace globalThis.fetch. `routes` match on "METHOD /path?query"; anything
 * unmatched answers 200 {}. Returns the recorded calls and a restore function.
 * Nothing here can reach the network: a test that forgets to install it would,
 * so every test that may call GoHighLevel installs it first.
 */
export function stubFetch(routes: Route[] = []): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const call: Call = {
      method: (init?.method ?? "GET").toUpperCase(), path: u.pathname + u.search,
      body: typeof init?.body === "string" ? JSON.parse(init.body) as Row : null,
    };
    calls.push(call);
    const hit = routes.find(([re]) => re.test(`${call.method} ${call.path}`));
    const r = hit ? hit[1](call) : {};
    return Promise.resolve(new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } }));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

/** The routes a healthy merchant-email send needs. */
export const HEALTHY_MAIL: Route[] = [
  [/^GET \/contacts\/ct_1$/, () => ({ body: { contact: { id: "ct_1", email: "avery@example.com" } } })],
  [/^POST \/contacts\/upsert/, () => ({ body: { contact: { id: "ct_1" } } })],
  [/^POST \/conversations\/messages$/, () => ({ body: { messageId: "msg_1", conversationId: "conv_1" } })],
];
