import { readBoundedJson } from "../shield/perimeter";
import type { Env } from "../types";

const dayMs = 86_400_000;
const clock = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Fortaleza", year:"numeric", month:"2-digit", day:"2-digit"});

export async function refreshPtax(env: Env, now = Date.now(), transport?: typeof fetch) {
  const today = clock.format(now);
  const date = (iso: string) => iso.slice(5, 7) + "-" + iso.slice(8, 10) + "-" + iso.slice(0, 4);
  const url = new URL("https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoDolarPeriodo(dataInicial=@inicio,dataFinalCotacao=@fim)");
  url.searchParams.set("@inicio", "'" + date(clock.format(now - 7 * dayMs)) + "'");
  url.searchParams.set("@fim", "'" + date(today) + "'");
  url.searchParams.set("$format", "json");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const init: RequestInit = { headers: { Accept: "application/json" }, redirect: "manual", signal: controller.signal };
    const response = await (transport ? transport(url, init) : globalThis.fetch(url, init));
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("ptax_unavailable");
    }
    const payload = await readBoundedJson(response, 32768) as {value?: unknown};
    if (!Array.isArray(payload?.value)) throw new Error("ptax_invalid");
    const quotes = payload.value.flatMap(row => {
      const time = typeof row?.dataHoraCotacao === "string" ? row.dataHoraCotacao : "";
      const sale = row?.cotacaoVenda;
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/u.test(time) ||
          typeof sale !== "number" || !Number.isFinite(sale) || sale < 1 || sale > 50) return [];
      const quotedAt = Date.parse(time.slice(0, 23).replace(" ", "T") + "-03:00");
      return Number.isFinite(quotedAt) && quotedAt <= now && quotedAt > now - 7 * dayMs
        ? [{day: time.slice(0, 10), quotedAt, saleMicros: Math.round(sale * 1_000_000)}] : [];
    }).sort((a, b) => b.quotedAt - a.quotedAt);
    const quote = quotes[0];
    if (!quote) throw new Error("ptax_no_quote");
    await env.DB.prepare(`INSERT INTO finops_ptax(quote_day,quoted_at_ms,valid_until_ms,sale_brl_micros,cents_per_usd,source,fetched_ms)
      VALUES(?,?,?,?,?,'BCB/PTAX/USD/venda',?)
      ON CONFLICT(quote_day) DO UPDATE SET quoted_at_ms=excluded.quoted_at_ms,valid_until_ms=excluded.valid_until_ms,
        sale_brl_micros=excluded.sale_brl_micros,cents_per_usd=excluded.cents_per_usd,fetched_ms=excluded.fetched_ms
      WHERE excluded.quoted_at_ms>=finops_ptax.quoted_at_ms`).bind(quote.day, quote.quotedAt, quote.quotedAt + 7 * dayMs,
      quote.saleMicros, Math.ceil(quote.saleMicros * 115 / 1_000_000), now).run();
    return quote;
  } finally {
    clearTimeout(timer);
  }
}
