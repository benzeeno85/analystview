import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import App from "./App";

const json = (status, body) => ({
  ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body,
});
const quote = meta => json(200, { chart: { result: [{ meta }] } });
const now = () => Math.floor(Date.now() / 1000);

// Answers quote requests with `onQuote(symbol)`; every other source is down.
function serve(onQuote) {
  global.fetch = jest.fn(async url => {
    const u = new URL(url, "http://localhost");
    return u.searchParams.get("type") === "quote" ? onQuote(u.searchParams.get("symbol")) : json(502, {});
  });
}
const card = name => within(screen.getByText(name).closest("[style*='cursor: pointer']"));

beforeAll(() => { AbortSignal.timeout = AbortSignal.timeout || (() => undefined); });

test.each([["📈 Stocks", "Apple Inc."], ["🧺 ETFs", /^SPDR S&P 500/], ["🌐 Indices", "S&P 500"], ["🛢 Futures", /^Gold ·/]])(
  "%s cards show no price at all when quotes fail", async (tab, name) => {
    serve(() => json(502, {}));
    render(<App />);
    fireEvent.click(screen.getByText(tab));
    await waitFor(() => expect(card(name).getByText("Price unavailable")).toBeInTheDocument());
    fireEvent.click(screen.getByText(name));
    expect(await screen.findByText("Analyst report needs a current price")).toBeDisabled();
    expect(document.body.textContent).not.toMatch(/\$\d|[▲▼]|Seed Data/);
  });

test("a real quote is shown, and Retry replaces an unavailable one", async () => {
  let up = false;
  serve(() => up ? quote({ regularMarketPrice: 341.54, previousClose: 340, regularMarketTime: now() }) : json(502, {}));
  render(<App />);
  await waitFor(() => expect(card("Apple Inc.").getByText("Price unavailable")).toBeInTheDocument());
  up = true;
  fireEvent.click(card("Apple Inc.").getByText("↻ Retry"));
  await waitFor(() => expect(card("Apple Inc.").getByText("$341.54")).toBeInTheDocument());
  expect(card("Apple Inc.").getByText(/0\.45%/)).toBeInTheDocument();
  expect(card("Apple Inc.").getByText(/^As of /)).toBeInTheDocument();
  expect(card("Microsoft Corp.").getByText("Price unavailable")).toBeInTheDocument();
  expect(card("Microsoft Corp.").queryByText(/^As of /)).toBeNull();
});

test("gaps in a quote are not filled in", async () => {
  serve(symbol => ({
    AAPL: quote({ regularMarketPrice: 341.54, regularMarketTime: now() }),                                     // change unknown
    MSFT: quote({ previousClose: 500, regularMarketTime: now() }),                                             // no current price
    NVDA: quote({ regularMarketPrice: 33.91, previousClose: 33, regularMarketTime: now() - 109 * 86400 }),     // delisted
  }[symbol] || json(502, {})));
  render(<App />);
  await waitFor(() => expect(card("Apple Inc.").getByText("$341.54")).toBeInTheDocument());
  expect(card("Apple Inc.").queryByText(/%/)).toBeNull();
  await waitFor(() => expect(card("Microsoft Corp.").getByText("Price unavailable")).toBeInTheDocument());
  await waitFor(() => expect(card("NVIDIA Corp.").getByText("Price unavailable")).toBeInTheDocument());
});

const RATING = /Strong Buy|Strong Sell|\bHold\b|Bullish|Bearish|Piper Sandler|RBC Capital|analyst ratings/;
const live = () => quote({ regularMarketPrice: 341.54, previousClose: 340, regularMarketTime: now() });

test.each([["📈 Stocks", "Apple Inc."], ["🧺 ETFs", /^SPDR S&P 500/], ["🌐 Indices", "S&P 500"], ["🛢 Futures", /^Gold ·/]])(
  "%s show no analyst rating without a ratings source", async (tab, name) => {
    serve(live);
    render(<App />);
    fireEvent.click(screen.getByText(tab));
    await waitFor(() => expect(card(name).getByText(/341\.54/)).toBeInTheDocument());
    fireEvent.click(screen.getByText(name));
    expect(document.body.textContent).not.toMatch(RATING);
  });

test("Finnhub ratings are shown as supplied, and never looked up for TSX tickers", async () => {
  sessionStorage.setItem("av_keys", JSON.stringify({ finnhub: "test-key" }));
  const asked = [];
  global.fetch = jest.fn(async url => {
    const u = new URL(url, "http://localhost"), symbol = u.searchParams.get("symbol");
    if (u.searchParams.get("type") === "quote") return live();
    if (u.pathname.includes("recommendation")) { asked.push(symbol); return json(200, symbol === "AAPL" ? [{ strongBuy: 3, buy: 2, hold: 0, sell: 0, strongSell: 0 }] : []); }
    if (u.pathname.includes("price-target")) return json(200, symbol === "AAPL" ? { targetMean: 400 } : {});
    return json(502, {});
  });
  render(<App />);
  await waitFor(() => expect(card("Apple Inc.").getByText("5 analyst ratings · Finnhub")).toBeInTheDocument());
  expect(card("Apple Inc.").getByText("Strong Buy")).toBeInTheDocument();
  expect(card("Apple Inc.").getByText(/\$400\.00/)).toBeInTheDocument();
  expect(card("Microsoft Corp.").queryByText(RATING)).toBeNull();
  asked.length = 0;
  fireEvent.click(screen.getByText("🇨🇦 TSX"));
  await waitFor(() => expect(card("Royal Bank of Canada").getByText("$341.54")).toBeInTheDocument());
  expect(asked).toEqual([]);
  sessionStorage.clear();
});
