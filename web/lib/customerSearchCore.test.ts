import { test } from "node:test";
import assert from "node:assert/strict";
import { markPhone, markText, phoneTerm } from "./customerSearchCore";

const hits = (parts: { text: string; hit: boolean }[]) => parts.map(part => part.hit ? `[${part.text}]` : part.text).join("");

test("a search is part of a phone number only when it holds nothing else and has three digits", () => {
  assert.equal(phoneTerm("(805) 720"), "805720");
  assert.equal(phoneTerm("720-41"), "72041");
  assert.equal(phoneTerm("12"), null);
  assert.equal(phoneTerm("123 Main"), null);
  assert.equal(phoneTerm("DEMO-1001"), null);
});

test("what matched is marked once, whatever its case", () => {
  assert.equal(hits(markText("4000 Cedarhurst Ln", "cedar")), "4000 [Cedar]hurst Ln");
  assert.equal(hits(markText("123 123rd St", "123")), "[123] 123rd St");
  assert.equal(hits(markText("Maya Nelson", "")), "Maya Nelson");
  assert.equal(hits(markText("Maya Nelson", "wendy")), "Maya Nelson");
});

test("a phone is marked across its punctuation", () => {
  assert.equal(hits(markPhone("(805) 720-4160", "7204")), "(805) [720-4]160");
  assert.equal(hits(markPhone("(805) 720-4160", "805")), "([805]) 720-4160");
  assert.equal(hits(markPhone("(805) 720-4160", "0")), "(8[0]5) 720-4160");
  assert.equal(hits(markPhone("(805) 720-4160", "999")), "(805) 720-4160");
  assert.equal(hits(markPhone("ext only", "123")), "ext only");
});
