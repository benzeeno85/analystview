// Vercel serverless function — multi-source live market data.
// QUOTES:  Yahoo (2 hosts, raced) first. Only if Yahoo fails, Stooq (all US/TSX
//          tickers + curated indices/futures) and Twelve Data (optional key,
//          800 free calls/day) run in PARALLEL and the first usable one wins.
// OPTIONS: Yahoo Finance (2 hosts, raced concurrently).
// NEWS:    Yahoo Finance search + CNBC + BNN Bloomberg, merged and deduped.
// (The app itself also falls back to Alpha Vantage for real options chains client-side.)
//
// OPTIONAL — widen quote coverage further with a free Twelve Data key:
//   1. Sign up free at https://twelvedata.com (no credit card, 800 calls/day)
//   2. Dashboard -> copy your API Key
//   3. Vercel -> Settings -> Environment Variables -> add TWELVE_DATA_KEY -> redeploy

export const config = { maxDuration: 30 };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const YAHOO_TIMEOUT_MS = 5000;
// Quotes try Yahoo, then the fallbacks. The app gives up after 8s, so both steps together must fit.
const QUOTE_TIMEOUT_MS = 3500;
const NEWS_TIMEOUT_MS = 7000;
const NEWS_PER_SOURCE = 8;
const NEWS_TOTAL_LIMIT = 15;
const NEWS_DEDUPE_KEY_LEN = 50;

// Parse a numeric field; returns undefined (not NaN/0-as-falsy) when missing.
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : undefined; };

// Build the Yahoo-chart-shaped envelope the front-end expects from any provider.
function toYahooChart(source, { price, prevClose, open, high, low, volume }) {
  return {
    chart: { result: [{ meta: {
      regularMarketPrice: price,
      previousClose: prevClose,
      regularMarketDayHigh: num(high),
      regularMarketDayLow: num(low),
      regularMarketOpen: num(open),
      regularMarketVolume: num(volume),
      dataSource: source,
    } }] },
  };
}

// Yahoo's chart meta no longer includes previousClose or regularMarketOpen, and without
// previousClose the front-end shows every change as 0. Fill both in, in place.
function fillYahooQuoteGaps(result) {
  const { meta } = result;
  const bars = result.indicators?.quote?.[0] || {};
  if (num(meta.previousClose) === undefined) {
    const price = num(meta.regularMarketPrice);
    const pct = num(meta.regularMarketChangePercent);
    const barClose = (bars.close || []).slice(0, -1).filter(v => num(v) !== undefined).pop();
    const fromPct = price !== undefined && pct !== undefined && pct > -100 ? price / (1 + pct / 100) : undefined;
    // The percent is Yahoo's own figure but is rounded, so take the exact daily close when the
    // two agree. They differ for futures, whose settlement price is not the last daily close.
    const agree = fromPct !== undefined && barClose !== undefined && Math.abs(barClose / fromPct - 1) < 2e-5;
    meta.previousClose = agree ? barClose : fromPct ?? barClose ?? num(meta.chartPreviousClose);
  }
  // Yahoo reports 0 for the open of some indices, which means "unknown".
  if (num(meta.regularMarketOpen) === undefined) meta.regularMarketOpen = num(bars.open?.at(-1)) || undefined;
}

// Resolve with the first non-null result; null if every promise yields null/rejects.
function firstNonNull(promises) {
  return Promise.any(promises.map(p => p.then(v => v ?? Promise.reject(new Error("empty")))))
    .catch(() => null);
}

// Yahoo symbol -> Stooq symbol (only well-known mappings; others skip the Stooq step)
const STOOQ_MAP = {
  "^GSPC":"^spx", "^DJI":"^dji", "^IXIC":"^ndq", "^GDAXI":"^dax", "^FCHI":"^cac",
  "^N225":"^nkx", "^HSI":"^hsi", "^FTSE":"^ukx",
  "GC=F":"gc.f", "SI=F":"si.f", "HG=F":"hg.f", "PL=F":"pl.f", "PA=F":"pa.f",
  "CL=F":"cl.f", "BZ=F":"cb.f", "NG=F":"ng.f", "RB=F":"rb.f", "HO=F":"ho.f",
  "ZC=F":"zc.f", "ZW=F":"zw.f", "ZS=F":"zs.f", "KC=F":"kc.f", "SB=F":"sb.f", "CC=F":"cc.f",
};

function resolveStooqSymbol(symbol) {
  if (STOOQ_MAP[symbol]) return STOOQ_MAP[symbol];
  if (/\.TO$/i.test(symbol)) return symbol.replace(/\.TO$/i, "").toLowerCase() + ".ca";
  if (/^[A-Z]{1,5}$/i.test(symbol)) return symbol.toLowerCase() + ".us";
  return null;
}

async function tryStooq(symbol) {
  const s = resolveStooqSymbol(symbol);
  if (!s) return null;
  try {
    const r = await fetch(`https://stooq.com/q/d/l/?s=${encodeURIComponent(s)}&i=d`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS) });
    if (!r.ok) return null;
    const csv = await r.text();
    const rows = csv.trim().split("\n").filter(l => l && !l.startsWith("Date"));
    if (rows.length < 2) return null;
    const last = rows[rows.length - 1].split(",");
    const prev = rows[rows.length - 2].split(",");
    const price = parseFloat(last[4]), prevClose = parseFloat(prev[4]);
    if (!isFinite(price) || !isFinite(prevClose)) return null;
    return toYahooChart("Stooq", { price, prevClose, open: last[1], high: last[2], low: last[3], volume: last[5] });
  } catch (err) { console.warn("Stooq quote failed:", err?.message); return null; }
}

// Twelve Data — optional, genuinely free (800 calls/day, no credit card).
// Best for plain stock tickers; skipped automatically for index/futures symbols
// it doesn't recognise (^GSPC, GC=F, etc.) since those fall back to Stooq/Yahoo.
async function tryTwelveData(symbol) {
  const key = process.env.TWELVE_DATA_KEY;
  if (!key) return null;
  if (!/^[A-Z]{1,5}(\.TO)?$/i.test(symbol)) return null; // only plain US/TSX tickers
  try {
    const params = new URLSearchParams({
      symbol: symbol.replace(/\.TO$/i, ""),
      apikey: key,
      ...(/\.TO$/i.test(symbol) && { exchange: "TSX" }),
    });
    const r = await fetch(`https://api.twelvedata.com/quote?${params}`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS),
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (d.status === "error") { console.warn("Twelve Data error:", d.code, d.message); return null; }
    if (!d.close) return null;
    const price = parseFloat(d.close), prevClose = parseFloat(d.previous_close);
    if (!isFinite(price)) return null;
    return toYahooChart("Twelve Data", {
      price, prevClose: isFinite(prevClose) ? prevClose : price,
      open: d.open, high: d.high, low: d.low, volume: d.volume,
    });
  } catch (err) { console.warn("Twelve Data quote failed:", err?.message); return null; }
}

async function tryYahoo(path, timeoutMs = YAHOO_TIMEOUT_MS) {
  const attempt = async (host) => {
    const r = await fetch(`https://${host}${path}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const d = await r.json().catch(() => null);
    if (r.ok && d) return d;
    throw new Error(`${host} empty/failed`);
  };
  try {
    return await Promise.any(["query1.finance.yahoo.com", "query2.finance.yahoo.com"].map(attempt));
  } catch (_) {
    return null;
  }
}

// ── News: CNBC + BNN Bloomberg, alongside Yahoo ────────────────────────────
function parseRssItems(xml, sourceName, limit = 10) {
  if (!xml) return [];
  const clean = s => (s || "")
    .replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/<[^>]+>/g, "").trim();
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && items.length < limit) {
    const block = m[1];
    const title = clean((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const link = clean((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
    const rawDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1];
    const t = rawDate ? new Date(rawDate).getTime() : NaN;
    if (title) {
      items.push({ title, link, pubDate: Number.isNaN(t) ? null : new Date(t).toISOString(), source: sourceName });
    }
  }
  return items;
}

async function fetchGoogleNewsRss(query, { site, name, hl, gl }) {
  try {
    const q = encodeURIComponent(`site:${site} ${query}`);
    const r = await fetch(`https://news.google.com/rss/search?q=${q}&hl=${hl}&gl=${gl}&ceid=${gl}:en`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(NEWS_TIMEOUT_MS),
    });
    if (!r.ok) return [];
    return parseRssItems(await r.text(), name, NEWS_PER_SOURCE);
  } catch (_) { return []; }
}

const fetchCnbcNews = q => fetchGoogleNewsRss(q, { site: "cnbc.com", name: "CNBC", hl: "en-US", gl: "US" });
const fetchBnnBloombergNews = q => fetchGoogleNewsRss(q, { site: "bnnbloomberg.ca", name: "BNN Bloomberg", hl: "en-CA", gl: "CA" });

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const { type, symbol, date, name } = req.query || {};
  // Reject arrays/non-strings and malformed values before they reach upstream hosts.
  if (typeof type !== "string" || typeof symbol !== "string" || !/^[\^A-Za-z0-9.=\-]{1,20}$/.test(symbol)) {
    return res.status(400).json({ error: "bad_request", message: "Missing or invalid 'type' or 'symbol'" });
  }
  if (date !== undefined && !/^\d{1,12}$/.test(date)) {
    return res.status(400).json({ error: "bad_request", message: "Invalid 'date'" });
  }
  const sym = encodeURIComponent(symbol);
  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");

  if (type === "quote") {
    // Yahoo first; fallbacks only run (in parallel) if it fails, saving latency and API quota.
    const y = await tryYahoo(`/v8/finance/chart/${sym}?interval=1d&range=2d`, QUOTE_TIMEOUT_MS);
    const result = y?.chart?.result?.[0];
    if (result?.meta) {
      fillYahooQuoteGaps(result);
      return res.status(200).json(y);
    }
    const fallback = await firstNonNull([tryTwelveData(symbol), tryStooq(symbol)]);
    if (fallback) return res.status(200).json(fallback);
    return res.status(502).json({ error: "quote_unavailable", message: `No source could provide a quote for ${symbol}` });
  }

  if (type === "options") {
    const y = await tryYahoo(`/v7/finance/options/${sym}${date ? `?date=${encodeURIComponent(date)}` : ""}`);
    if (y?.optionChain?.result?.[0]?.options?.[0]?.calls?.length) return res.status(200).json(y);
    return res.status(502).json({ error: "options_unavailable", message: `Yahoo could not provide options for ${symbol}. The app will fall back to Alpha Vantage automatically.` });
  }

  if (type === "news") {
    const query = typeof name === "string" && name ? name : symbol;
    const [yahooRaw, cnbc, bnn] = await Promise.all([
      tryYahoo(`/v1/finance/search?q=${sym}&quotesCount=0&newsCount=10`),
      fetchCnbcNews(query),
      fetchBnnBloombergNews(query),
    ]);
    const yahooItems = (yahooRaw?.news || []).map(n => ({
      title: n.title, link: n.link,
      pubDate: n.providerPublishTime ? new Date(n.providerPublishTime * 1000).toISOString() : null,
      source: n.publisher || "Yahoo Finance",
    }));
    const merged = [...yahooItems, ...cnbc, ...bnn].filter(n => n.title);
    const seen = new Set(); const deduped = [];
    for (const n of merged) {
      const k = n.title.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, NEWS_DEDUPE_KEY_LEN);
      if (!seen.has(k)) { seen.add(k); deduped.push(n); }
    }
    deduped.sort((a, b) => (b.pubDate || "").localeCompare(a.pubDate || ""));
    if (deduped.length) return res.status(200).json({ news: deduped.slice(0, NEWS_TOTAL_LIMIT) });
    return res.status(502).json({ error: "news_unavailable", message: "No news source responded" });
  }

  return res.status(400).json({ error: "bad_request", message: "type must be 'quote', 'options' or 'news'" });
}