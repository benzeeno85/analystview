/** @jest-environment node */
import handler from "../api/market-data";

test.each([["BRK.B", "BRK-B"], ["RCI.B.TO", "RCI-B.TO"], ["BCE.TO", "BCE.TO"], ["T.TO", "T.TO"], ["TX60.TS", "TX60.TS"], ["DX-Y.NYB", "DX-Y.NYB"], ["GC=F", "GC=F"]])(
  "quote for %s asks Yahoo for %s", async (symbol, expected) => {
    const asked = [];
    global.fetch = jest.fn(async url => {
      asked.push(decodeURIComponent(new URL(url).pathname.split("/").pop()));
      return { ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 1, previousClose: 1 } }] } }) };
    });
    const res = { setHeader() {}, status() { return this; }, json() {} };
    await handler({ method: "GET", query: { type: "quote", symbol } }, res);
    expect(new Set(asked)).toEqual(new Set([expected]));
  });
