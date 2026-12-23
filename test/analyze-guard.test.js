import assert from "node:assert/strict";
import test from "node:test";
import { createAnalyzeGuard, MAX_PAYLOAD_BYTES } from "../api/_analyze-guard.js";

const request = (overrides = {}) => ({
  headers: { "x-forwarded-for": "203.0.113.5", "sec-fetch-site": "same-origin", ...overrides.headers },
  body: overrides.body ?? { currentViewData: { rows: [] } }
});

test("allows ordinary use, then limits one visitor until the window passes", () => {
  let time = 0;
  const guard = createAnalyzeGuard(() => time);
  for (let i = 0; i < 60; i += 1) assert.equal(guard(request()), null);
  assert.equal(guard(request()).status, 429);
  assert.equal(guard(request({ headers: { "x-forwarded-for": "203.0.113.6" } })), null);
  time = 10 * 60 * 1000;
  assert.equal(guard(request()), null);
});

test("caps total calls per day across visitors, then resets", () => {
  let time = 0;
  const guard = createAnalyzeGuard(() => time);
  for (let i = 0; i < 300; i += 1) assert.equal(guard(request({ headers: { "x-forwarded-for": `visitor-${i}` } })), null);
  assert.equal(guard(request({ headers: { "x-forwarded-for": "new" } })).reason, "daily limit");
  time = 24 * 60 * 60 * 1000;
  assert.equal(guard(request({ headers: { "x-forwarded-for": "new" } })), null);
});

test("refuses other sites and oversized payloads", () => {
  const guard = createAnalyzeGuard(() => 0);
  assert.equal(guard(request({ headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal(guard(request({ body: { currentViewData: "x".repeat(MAX_PAYLOAD_BYTES) } })).status, 413);
});
