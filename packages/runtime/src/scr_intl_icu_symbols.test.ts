import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// The macOS carrier (scr_intl_icu_system.c) opens the system ICU and calls
// every entry point through a pointer the header (scr_intl_icu.h) declares.
// A declared pointer the carrier never defines is a link error for every
// darwin Intl binary — the failure Apple's carrier showed once with the
// collator's four entry points — and only a darwin link would catch it, so
// the two sources are checked here, on any host.
const src = dirname(fileURLToPath(import.meta.url));

async function symbols() {
  const [header, carrier] = await Promise.all([
    readFile(join(src, "scr_intl_icu.h"), "utf8"),
    readFile(join(src, "scr_intl_icu_system.c"), "utf8"),
  ]);
  const of = (text: string, pattern: RegExp): Set<string> =>
    new Set([...text.matchAll(pattern)].map((match) => match[1]!));
  return {
    externs: of(header, /extern __typeof__\(&(\w+)\) scr_icu_\1;/g),
    definitions: of(carrier, /^__typeof__\(&(\w+)\) scr_icu_\1;$/gm),
    entries: of(carrier, /\{ "(\w+)", \(void \*\*\)&scr_icu_\1 \}/g),
  };
}

test("the carrier defines every ICU pointer the header declares", async () => {
  const { externs, definitions } = await symbols();
  expect(externs.size).toBeGreaterThan(50);
  expect([...externs].filter((name) => !definitions.has(name))).toEqual([]);
});

test("the carrier resolves exactly the pointers the header declares", async () => {
  const { externs, definitions, entries } = await symbols();
  expect([...entries].filter((name) => !definitions.has(name))).toEqual([]);
  expect([...externs].filter((name) => !entries.has(name))).toEqual([]);
  expect([...entries].filter((name) => !externs.has(name))).toEqual([]);
});
