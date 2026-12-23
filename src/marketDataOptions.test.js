/** @jest-environment node */
const day = offset => Math.floor(Date.now() / 86400000 + offset) * 86400;
const near = day(3), far = day(10);
const reply = (status, body, cookies = []) => ({
  ok: status < 400, status, headers: { getSetCookie: () => cookies },
  text: async () => String(body), json: async () => body,
});
const chain = (expirationDate, expirationDates = [near, far]) => ({ optionChain: { result: [{
  expirationDates, quote: { regularMarketPrice: 100, regularMarketTime: 1 },
  options: [{ expirationDate, calls: [{ strike: 100, lastPrice: 1 }], puts: [] }],
}] } });

async function run(query, { crumb = () => reply(200, "abc123xyz"), options }) {
  const calls = [];
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    if (url.includes("fc.yahoo.com")) return reply(404, "", ["A3=session; Path=/"]);
    if (url.includes("getcrumb")) return crumb();
    return options(new URL(url), calls);
  });
  let handler;
  jest.isolateModules(() => { handler = require("../api/market-data").default; }); // fresh session cache
  const request = () => new Promise(resolve => {
    const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(body) { resolve({ code: this.code, body }); } };
    handler({ method: "GET", query: { type: "options", symbol: "AAPL", ...query } }, res);
  });
  return { ...(await request()), calls, request };
}

beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));

test("sends the session cookie with its matching crumb", async () => {
  const { code, body, calls } = await run({}, { options: () => reply(200, chain(near)) });
  expect(code).toBe(200);
  expect(body.optionChain.result[0].dataSource).toBe("Yahoo Finance");
  expect(calls[2].url).toContain("crumb=abc123xyz");
  expect(calls[2].init.headers.Cookie).toBe("A3=session");
});

test("renews an expired session once", async () => {
  let n = 0;
  const { code, calls } = await run({}, { options: () => (n++ ? reply(200, chain(near)) : reply(401, {})) });
  expect(code).toBe(200);
  expect(calls.filter(c => c.url.includes("getcrumb"))).toHaveLength(2);
});

test("returns 502 when Yahoo rate-limits, and does not keep asking", async () => {
  const { code, body, calls, request } = await run({}, { crumb: () => reply(429, "Too Many Requests") });
  expect(code).toBe(502);
  expect(body.optionChain).toBeUndefined();
  expect((await request()).code).toBe(502);
  expect(calls).toHaveLength(2);
});

test("never substitutes a different expiry", async () => {
  const { code } = await run({ date: String(far) }, { options: () => reply(200, chain(near)) });
  expect(code).toBe(502);
});

test("moves past an expired chain to the next expiry", async () => {
  const { body } = await run({}, {
    options: url => reply(200, chain(Number(url.searchParams.get("date")) || day(-2), [day(-2), near])),
  });
  expect(body.optionChain.result[0].options[0].expirationDate).toBe(near);
  expect(body.optionChain.result[0].expirationDates).toEqual([near]);
});
