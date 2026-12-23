// Pure helpers for options data. Nothing here invents a value: a figure the exchange did
// not supply stays null, and the UI shows it as "—".

const DAY_MS = 24 * 60 * 60 * 1000;
// Expiries are keyed as midnight UTC of the expiry date; US options stop trading at 4pm New
// York time that day. 21:00 UTC is 4pm in winter and 5pm in summer.
const CLOSE_OFFSET_MS = 21 * 60 * 60 * 1000;

export const expiryToISO = unix => new Date(unix * 1000).toISOString().slice(0, 10);
export const isoToExpiry = iso => Date.parse(`${iso}T00:00:00Z`) / 1000;

// Fractional days until the contract stops trading; negative once it has expired.
export const daysToExpiry = (unix, now = Date.now()) => (unix * 1000 + CLOSE_OFFSET_MS - now) / DAY_MS;

const positive = v => (Number.isFinite(v) && v > 0 ? v : null);

// Last traded price, else the midpoint of a two-sided quote, else null.
export function contractPremium(c) {
  if (positive(c.lastPrice)) return c.lastPrice;
  return positive(c.bid) && positive(c.ask) ? (c.bid + c.ask) / 2 : null;
}

// Implied volatility as a fraction. Yahoo sends ~0.00001 when there is no quote to derive it from.
export const contractIV = c => (positive(c.impliedVolatility) && c.impliedVolatility >= 0.01 ? c.impliedVolatility : null);

const pdf = x => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
function cdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = pdf(x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

// Black-Scholes Greeks (zero rates and dividends). Theta is per calendar day, vega per 1 IV point.
export function blackScholesGreeks(S, K, T, iv, isCall) {
  if (!(S > 0 && K > 0 && T > 0 && iv > 0)) return null;
  const sqT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / (iv * sqT);
  return {
    delta: isCall ? cdf(d1) : cdf(d1) - 1,
    gamma: pdf(d1) / (S * iv * sqT),
    theta: -(S * pdf(d1) * iv) / (2 * sqT) / 365,
    vega: (S * pdf(d1) * sqT) / 100,
  };
}

// Greeks from the exchange when supplied, else computed from the contract's own IV, else null.
export function contractGreeks(c, spot, expiry, isCall) {
  if (Number.isFinite(c.delta) && (c.delta !== 0 || c.gamma)) {
    return { delta: c.delta, gamma: c.gamma ?? null, theta: c.theta ?? null, vega: c.vega ?? null, computed: false };
  }
  const g = blackScholesGreeks(spot, c.strike, daysToExpiry(expiry) / 365, contractIV(c), isCall);
  return g ? { ...g, computed: true } : { delta: null, gamma: null, theta: null, vega: null, computed: false };
}

// "Yahoo Finance · delayed about 15 min · as of Dec 22, 3:59 PM", in the reader's own time zone.
export function describeSource({ source, delayMinutes, asOf, sessionDate }) {
  if (sessionDate) return `${source} · closing prices from ${sessionDate}`;
  const parts = [source];
  if (delayMinutes) parts.push(`delayed about ${delayMinutes} min`);
  if (asOf) parts.push(`as of ${formatTime(asOf)}`);
  return parts.join(" · ");
}

export const formatTime = unix =>
  new Date(unix * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
