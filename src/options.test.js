import { blackScholesGreeks, contractGreeks, contractIV, contractPremium, daysToExpiry, isoToExpiry } from "./options";

const expiry = isoToExpiry("2027-01-15");

test("a contract without a trade or two-sided quote has no price", () => {
  expect(contractPremium({ lastPrice: 1.2, bid: 1, ask: 2 })).toBe(1.2);
  expect(contractPremium({ lastPrice: 0, bid: 1, ask: 2 })).toBe(1.5);
  expect(contractPremium({ lastPrice: 0, bid: 0, ask: 2 })).toBeNull();
  expect(contractPremium({})).toBeNull();
});

test("Yahoo's near-zero placeholder IV counts as missing, and so do Greeks built on it", () => {
  const c = { strike: 100, impliedVolatility: 0.00001 };
  expect(contractIV(c)).toBeNull();
  expect(contractGreeks(c, 100, expiry, true).delta).toBeNull();
});

test("Greeks match reference Black-Scholes values", () => {
  // S=K=100, T=1y, vol 20%, r=0
  const g = blackScholesGreeks(100, 100, 1, 0.2, true);
  expect(g.delta).toBeCloseTo(0.5398, 4);
  expect(g.gamma).toBeCloseTo(0.01985, 5);
  expect(g.vega).toBeCloseTo(0.397, 3);
  expect(g.theta * 365).toBeCloseTo(-3.97, 2);
  expect(blackScholesGreeks(100, 100, 1, 0.2, false).delta).toBeCloseTo(-0.4602, 4);
});

test("a contract stays live on its expiry day and expires after the close", () => {
  expect(daysToExpiry(expiry, Date.parse("2027-01-15T15:00:00Z"))).toBeGreaterThan(0);
  expect(daysToExpiry(expiry, Date.parse("2027-01-15T22:00:00Z"))).toBeLessThan(0);
});
