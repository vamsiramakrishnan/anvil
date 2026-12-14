// Exercise the exact helper emitted into standalone TypeScript clients.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TYPESCRIPT_SOAP } from "../packages/generators/src/sdk/soap.ts";
import { parseXml, xmlToValue } from "../packages/runtime/src/xml.ts";

const dir = mkdtempSync(join(tmpdir(), "anvil-soap-"));
let sdk;
try {
  const file = join(dir, "soap.mts");
  writeFileSync(file, TYPESCRIPT_SOAP);
  sdk = await import(pathToFileURL(file).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

let cases = 0;
function check(xml, expected) {
  const envelope = `<s:Envelope xmlns:s="urn:s"><s:Body>${xml}</s:Body></s:Envelope>`;
  assert.deepEqual(xmlToValue(parseXml(xml)), expected, xml);
  assert.deepEqual(sdk.decodeEnvelope({ responseElement: "Result" }, envelope), expected, xml);
  cases++;
}
for (const key of ["name", "constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
  check(`<Result ${key}="a&amp;b"/>`, { [key]: "a&b" });
  for (const count of [1, 2, 5]) {
    const fields = `<${key}>&#65;<![CDATA[&]]></${key}>`.repeat(count);
    check(`<Result>${fields}</Result>`, { [key]: count === 1 ? "A&" : Array(count).fill("A&") });
  }
}
check("<Result>&constructor;</Result>", "&constructor;");
for (const depth of [63, 64, 65]) {
  const xml = "<n>".repeat(depth) + "</n>".repeat(depth);
  if (depth <= 64) assert.deepEqual(parseXml(xml), sdk.parseXml(xml));
  else for (const parse of [parseXml, sdk.parseXml]) assert.throws(() => parse(xml));
  cases++;
}
console.log(`SOAP parity passed for ${cases} cases`);
