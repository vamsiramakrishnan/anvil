import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ONES = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const MUTANT_COUNT_PATTERN =
  /\b(one\s+hundred|a\s+hundred|hundred|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]+(?:one|two|three|four|five|six|seven|eight|nine))?|nineteen|eighteen|seventeen|sixteen|fifteen|fourteen|thirteen|twelve|eleven|ten|nine|eight|seven|six|five|four|three|two|one|zero|\d[\d,]*)\s+mutants\b/gi;

const DATED_MARKER_PATTERN = /<!--\s*(?:dated:\s*([^\s>][^>]*?)|\/dated)\s*-->/g;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseNumberToken(raw) {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (/^\d[\d,]*$/.test(normalized)) {
    return Number.parseInt(normalized.replace(/,/g, ""), 10);
  }
  if (normalized === "hundred" || normalized === "a hundred" || normalized === "one hundred") {
    return 100;
  }
  if (normalized in ONES) return ONES[normalized];
  const parts = normalized.split(/[\s-]+/);
  if (parts.length === 1 && parts[0] in TENS) return TENS[parts[0]];
  if (parts.length === 2 && parts[0] in TENS && parts[1] in ONES && ONES[parts[1]] >= 1 && ONES[parts[1]] <= 9) {
    return TENS[parts[0]] + ONES[parts[1]];
  }
  return undefined;
}

function isValidIsoDate(value) {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map((part) => Number.parseInt(part, 10));
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Replace masked ranges (dated blocks and code blocks/spans) with equal-length
 * whitespace preserving newlines so line numbers stay accurate.
 */
function blankPreservingNewlines(text) {
  return text.replace(/[^\n]/g, " ");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Load the authoritative mutant count from `<repoRoot>/tools/mutation/mutants.json`.
 */
export function loadMutantRosterCount(repoRoot) {
  const rosterPath = resolve(repoRoot, "tools", "mutation", "mutants.json");
  const parsed = JSON.parse(readFileSync(rosterPath, "utf8"));
  if (!Array.isArray(parsed?.mutants)) {
    throw new Error(`Invalid mutation roster at ${rosterPath}: expected a mutants array.`);
  }
  return parsed.mutants.length;
}

/**
 * Verify that every undated "<N> mutants" claim (digits or spelled-out numbers
 * up to one hundred) in `markdown` equals `expectedCount`. Historical claims
 * must be wrapped in `<!-- dated: YYYY-MM-DD --> ... <!-- /dated -->`.
 */
export function checkMutantCountsInMarkdown(markdown, label, expectedCount) {
  const failures = [];
  // Strip fenced code blocks first so markers inside examples do not confuse state.
  let masked = markdown.replace(/```[\s\S]*?```/g, blankPreservingNewlines);

  // Locate and mask balanced `<!-- dated: YYYY-MM-DD --> ... <!-- /dated -->` blocks.
  const rangesToMask = [];
  let openMarker = null;
  for (const match of masked.matchAll(DATED_MARKER_PATTERN)) {
    const full = match[0];
    const start = match.index ?? 0;
    const end = start + full.length;
    const isClosing = /^<!--\s*\/dated\s*-->$/.test(full);
    if (isClosing) {
      if (!openMarker) {
        failures.push(`${label}:${lineNumberAt(masked, start)}: unexpected <!-- /dated --> without an opening <!-- dated: YYYY-MM-DD -->`);
      } else {
        rangesToMask.push([openMarker.start, end]);
        openMarker = null;
      }
      continue;
    }
    const dateValue = (match[1] ?? "").trim();
    if (!isValidIsoDate(dateValue)) {
      failures.push(
        `${label}:${lineNumberAt(masked, start)}: invalid dated marker "${full}" (expected <!-- dated: YYYY-MM-DD -->)`,
      );
    }
    if (openMarker) {
      failures.push(
        `${label}:${lineNumberAt(masked, start)}: nested <!-- dated --> block before previous block at line ${openMarker.line} was closed`,
      );
      continue;
    }
    openMarker = { start, line: lineNumberAt(masked, start) };
  }
  if (openMarker) {
    failures.push(`${label}:${openMarker.line}: unclosed <!-- dated --> block (missing <!-- /dated -->)`);
  }

  for (const [start, end] of rangesToMask) {
    masked =
      masked.slice(0, start) +
      blankPreservingNewlines(masked.slice(start, end)) +
      masked.slice(end);
  }

  // Strip inline code spans outside dated blocks.
  masked = masked.replace(/`[^`\n]+`/g, blankPreservingNewlines);

  for (const match of masked.matchAll(MUTANT_COUNT_PATTERN)) {
    const token = match[1];
    const count = parseNumberToken(token);
    if (count === undefined) continue;
    if (count !== expectedCount) {
      const line = lineNumberAt(masked, match.index ?? 0);
      failures.push(
        `${label}:${line}: undated mutant count "${match[0]}" (${count}) disagrees with tools/mutation/mutants.json (${expectedCount}); update the count or wrap historical text in <!-- dated: YYYY-MM-DD --> ... <!-- /dated -->`,
      );
    }
  }

  return failures;
}
