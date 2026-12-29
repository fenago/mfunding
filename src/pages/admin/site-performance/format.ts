// Number / date formatting for /admin/site-performance.

export const fmtInt = (n: number) => Math.round(n).toLocaleString();
export const fmtPct = (ratio: number | null, digits = 1) => (ratio === null ? "—" : `${(ratio * 100).toFixed(digits)}%`);
export const fmtMs = (ms: number | null) => (ms === null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
export const fmtWhen = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};
export const fmtDuration = (s: number | null) => (s === null ? "—" : s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);
