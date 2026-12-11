import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { buildCFixture } from "../test/build-c.js";

const exec = promisify(execFile);

/* The tokenizer splits a pattern on code points: one TK_CHAR for a literal
 * character and one TK_ESCAPED_CHAR for an escaped one, whatever the
 * sequence's byte length, with the syntax after it still a token of its own.
 * The name cases pin "$" as a name code point at any position. The fixture
 * compiles scr_urlpattern.c into its own translation unit, so it sees the
 * token list directly; it links the regular-expression and URL units the file
 * calls. */
const EXPECTED = [
  "dollar-in-name: CHAR(2f) NAME(666f6f24626172) END()",
  "dollar-first: CHAR(2f) NAME(2461) END()",
  "two-byte: CHAR(2f) CHAR(c3a9) END()",
  "three-byte: CHAR(2f) CHAR(e282ac) END()",
  "four-byte: CHAR(2f) CHAR(f09f9880) END()",
  "two-byte-then-name: CHAR(2f) CHAR(c3a9) NAME(6162) END()",
  "three-byte-then-asterisk: CHAR(e282ac) ASTERISK(2a) END()",
  "four-byte-then-modifier: CHAR(2f) CHAR(f09f9880) OTHER_MODIFIER(3f) END()",
  "escaped-two-byte: CHAR(2f) ESCAPED_CHAR(c3a9) END()",
  "escaped-three-byte: ESCAPED_CHAR(e282ac) OPEN(7b) END()",
  "escaped-four-byte: ESCAPED_CHAR(f09f9880) OTHER_MODIFIER(2b) END()",
  "escaped-ascii: ESCAPED_CHAR(2e) ASTERISK(2a) END()",
  "truncated-escape: ESCAPED_CHAR(e282) END()",
  "truncated-char: CHAR(2f) CHAR(f09f) END()",
  "overlong-lead: CHAR(c0) CHAR(a9) ASTERISK(2a) END()",
  "stray-continuation: CHAR(a9) CHAR(7a) END()",
  "lead-past-f4: CHAR(f5) ASTERISK(2a) END()",
  "one token per UTF-8 code point",
];

const srcDir = import.meta.dirname;
const vendorDir = join(srcDir, "../vendor/quickjs-ng");
const linux = process.platform === "linux";

/* The runtime units the tokenizer's file calls, as the regex tests link them;
 * scr_urlpattern.c is compiled by the fixture itself. */
const SOURCES = [
  "scr_regex.c",
  "scr_assert.c",
  "scr_string.c",
  "scr_map.c",
  "scr_array.c",
  "scr_context.c",
  "scr_arena.c",
  "scr_json.c",
  "scr_bigint.c",
  "scr_exception.c",
  "scr_error.c",
  "scr_number.c",
  "scr_console.c",
  "scr_closure.c",
  "scr_object.c",
  "scr_union.c",
  "scr_cycle.c",
  "scr_alloc.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_path.c",
  "scr_bytes.c",
  "scr_shared.c",
].map((source) => join(srcDir, source));

const lanes = [
  { name: "plain", flags: [] },
  // ASan and the RC audit: every token string the fixture creates is
  // released, so the exit audit also proves the tokenizer leaks nothing.
  { name: "sanitized", flags: ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] },
];

for (const lane of lanes)
  test.skipIf(!linux)(
    `the tokenizer keeps "$" in names and splits at code point boundaries (${lane.name})`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-urlpattern-tokens-"));
      try {
        const bin = join(dir, "tokens");
        await buildCFixture({
          output: bin,
          flags: [
            "-std=c11",
            "-O1",
            "-g",
            "-I",
            vendorDir,
            ...(linux ? ["-D_GNU_SOURCE"] : []),
            ...lane.flags,
          ],
          sources: [
            join(srcDir, "scr_urlpattern.test.c"),
            join(vendorDir, "libregexp.c"),
            join(vendorDir, "libunicode.c"),
            ...SOURCES,
          ],
          libraries: linux ? ["-lm"] : [],
        });
        const { stdout, stderr } = await exec(bin, [], {
          timeout: 60000,
          env: {
            ...process.env,
            ASAN_OPTIONS: "halt_on_error=1",
            UBSAN_OPTIONS: "halt_on_error=1",
          },
        });
        expect(stdout.trimEnd().split("\n")).toEqual(EXPECTED);
        expect(stderr).toBe("");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
