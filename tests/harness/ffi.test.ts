/* Outbound native FFI is an integration lane rather than a corpus case:
 * Node has no equivalent static-link surface to differential-run. The same
 * TypeScript and native archive run through the LLVM backend, and the
 * result bytes must match. The fixture covers every value ABI class,
 * integer coercion, embedded-NUL/UTF-8 string spans, byte spans, format-2
 * raw/context callbacks, format-3 callback cstring/span copies (lossy UTF-8,
 * exact bytes, empty spans, ownership, and catchable throws), format-4
 * retained registration/release ownership, and format-5 foreign-thread
 * queue wakeup, concurrency, FIFO, fairness, string staging, and liveness. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile, loadFfiProfile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureRoot = join(repoRoot, "tests/ffi");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const flavor = sanitize ? "san" : "plain";
const cacheRoot = join(repoRoot, "node_modules/.cache/scriptc-tests/ffi", flavor);

function nativeArchive(): string {
  const outDir = join(cacheRoot, "native");
  mkdirSync(outDir, { recursive: true });
  const object = join(outDir, "native.o");
  const archive = join(outDir, "libnative.a");
  execFileSync("clang", [
    "-std=c11",
    ...(sanitize ? ["-O1", "-fsanitize=address"] : ["-O2"]),
    "-c",
    join(fixtureRoot, "native.c"),
    "-o",
    object,
  ]);
  execFileSync("ar", ["rcs", archive, object]);
  return archive;
}

function manifest(archive: string): string {
  const outDir = join(cacheRoot, "manifest");
  mkdirSync(outDir, { recursive: true });
  const profile = JSON.parse(readFileSync(join(fixtureRoot, "profile.json"), "utf8")) as {
    libraries: string[];
  };
  profile.libraries = [archive];
  const path = join(outDir, "profile.json");
  writeFileSync(path, JSON.stringify(profile, null, 2));
  return path;
}

const expected = [
  "42",
  "4 true 6",
  "8 false 10",
  "true false",
  "2 4294967295 -1",
  "429",
  "6",
  "12.5",
  "12",
  "28",
  "9",
  "42",
  "true 255 4000000000 -7 0.5",
  "4294967295",
  "6",
  "1:alpha|2:café|3:bad:�(",
  "0 NaN  ",
  "4 0 Bé 0,255,1",
  "caught callback boom",
  "first:11|second:1|second:3",
  "7",
  "caught retained boom 9",
  "4",
  "6 20",
  "lead:6|lead:7",
  "first:11|first:-1|second:12",
  "caught string callback boom: materialized",
  "1000 499500 true 0",
  "1:foreign-copy|2:foreign-copy|3:foreign-copy",
  "",
].join("\n");

describe.each(["llvm"] as const)("outbound native FFI, %s backend", (backend) => {
  test("calls the manifest-bound archive across every v1 ABI class plus v2/v3/v4/v5 callback ABI classes", async () => {
    const outDir = join(cacheRoot, backend);
    mkdirSync(outDir, { recursive: true });
    const result = await compile(join(fixtureRoot, "main.ts"), {
      outDir,
      outPath: join(outDir, "program"),
      backend,
      sanitize,
      ffiProfilePath: manifest(nativeArchive()),
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    expect(execFileSync(result.binaryPath, [], { encoding: "utf8" })).toBe(expected);
  });

  test("traps a NULL callback cstring with a precise boundary error", async () => {
    const outDir = join(cacheRoot, `null-cstring-${backend}`);
    mkdirSync(outDir, { recursive: true });
    const entry = join(outDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    writeFileSync(
      entry,
      [
        "declare function nativeNullCString(callback: (value: string) => void): void;",
        "nativeNullCString((value) => console.log(value));",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profilePath,
      JSON.stringify({
        ffi_format: 3,
        functions: [
          {
            name: "nativeNullCString",
            symbol: "sf_null_cstring",
            params: [
              {
                callback: {
                  id: "nullCString",
                  params: ["cstring", { context: "nullCString" }],
                  returns: "void",
                  lifetime: "call",
                },
              },
              { context: "nullCString" },
            ],
            returns: "void",
          },
        ],
        libraries: [nativeArchive()],
      }),
    );
    const result = await compile(entry, {
      outDir,
      outPath: join(outDir, "program"),
      backend,
      sanitize,
      ffiProfilePath: profilePath,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("scriptc: native callback passed a NULL cstring");
  });

  test("a throw from marshalled delivery follows timer-style uncaught behavior and drains safely", async () => {
    const outDir = join(cacheRoot, `foreign-throw-${backend}`);
    mkdirSync(outDir, { recursive: true });
    const entry = join(outDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    writeFileSync(
      entry,
      [
        "declare function nativeForeignStart(callback: (value: number, label: string) => void): void;",
        "nativeForeignStart((value, _label) => {",
        "  console.log('foreign-before-throw', value);",
        "  throw new Error('foreign boom');",
        "});",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profilePath,
      JSON.stringify({
        ffi_format: 5,
        functions: [
          {
            name: "nativeForeignStart",
            symbol: "sf_foreign_start",
            params: [
              {
                callback: {
                  id: "tick",
                  params: ["f64", "cstring", { context: "tick" }],
                  returns: "void",
                  lifetime: "retained",
                  invoke: "foreign",
                },
              },
              { context: "tick" },
            ],
            returns: "void",
          },
        ],
        libraries: [nativeArchive()],
      }),
    );
    const result = await compile(entry, {
      outDir,
      outPath: join(outDir, "program"),
      backend,
      sanitize,
      ffiProfilePath: profilePath,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("foreign-before-throw 1\n");
    expect(run.stderr).toContain("Uncaught Error: foreign boom");
  });

  test.runIf(process.platform !== "win32")(
    "drains next-ticks before another ready event-loop station",
    async () => {
      const outDir = join(cacheRoot, `foreign-nexttick-${backend}`);
      mkdirSync(outDir, { recursive: true });
      const entry = join(outDir, "main.ts");
      const profilePath = join(outDir, "profile.json");
      writeFileSync(
        entry,
        [
          "declare function nativeForeignStart(callback: (value: number, label: string) => void): void;",
          "declare function nativeForeignStop(callback: (value: number, label: string) => void): void;",
          "process.once('SIGTERM', () => console.log('signal'));",
          "const tick = (value: number, _label: string) => {",
          "  if (value === 1) {",
          "    console.log('callback');",
          "    process.kill(process.pid, 'SIGTERM');",
          "    process.nextTick(() => console.log('nextTick'));",
          // Keep the loop alive long enough for Node-style signal delivery.
          "    setTimeout(() => {}, 50);",
          "  }",
          "  if (value === 3) nativeForeignStop(tick);",
          "};",
          "nativeForeignStart(tick);",
          "",
        ].join("\n"),
      );
      writeFileSync(
        profilePath,
        JSON.stringify({
          ffi_format: 5,
          functions: [
            {
              name: "nativeForeignStart",
              symbol: "sf_foreign_start",
              params: [
                {
                  callback: {
                    id: "tick",
                    params: ["f64", "cstring", { context: "tick" }],
                    returns: "void",
                    lifetime: "retained",
                    invoke: "foreign",
                  },
                },
                { context: "tick" },
              ],
              returns: "void",
            },
            {
              name: "nativeForeignStop",
              symbol: "sf_foreign_stop",
              params: [
                { callback: { release: "nativeForeignStart:tick" } },
                {
                  context: "nativeForeignStart:tick",
                },
              ],
              returns: "void",
            },
          ],
          libraries: [nativeArchive()],
        }),
      );
      const result = await compile(entry, {
        outDir,
        outPath: join(outDir, "program"),
        backend,
        sanitize,
        ffiProfilePath: profilePath,
      });
      if (!result.ok) {
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      }
      const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      expect(run.stdout).toBe("callback\nnextTick\nsignal\n");
    },
  );
});

test("manifest validation is strict and source-facing", () => {
  const path = join(cacheRoot, "invalid.json");
  mkdirSync(cacheRoot, { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      ffi_format: 1,
      functions: [{ name: "f", symbol: "not-a-C-symbol", params: [], returns: "f64" }],
    }),
  );
  const result = loadFfiProfile(path);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe("SC5001");
    expect(result.diagnostics[0]?.message).toContain("not a C identifier");
  }
});

test("manifest parsing and cache identity use one byte snapshot", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ffi-snapshot-"));
  const path = join(dir, "profile.json");
  try {
    const first = Buffer.from(
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "first", symbol: "first", params: [], returns: "void" }],
      }),
    );
    const second = Buffer.from(
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "second", symbol: "second", params: [], returns: "void" }],
      }),
    );
    writeFileSync(path, first);
    const loaded = loadFfiProfile(path);
    writeFileSync(path, second);

    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.profile.functions.map((fn) => fn.name)).toEqual(["first"]);
    expect(Buffer.from(loaded.profileBytes)).toEqual(first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manifest validation reports a missing native link input", () => {
  const path = join(cacheRoot, "missing-library.json");
  mkdirSync(cacheRoot, { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      ffi_format: 1,
      functions: [],
      libraries: ["does-not-exist.a"],
    }),
  );
  const result = loadFfiProfile(path);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe("SC5001");
    expect(result.diagnostics[0]?.message).toContain("cannot be read");
  }
});

test.each([
  {
    name: "a callback in format 1",
    profile: {
      ffi_format: 1,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            { callback: { id: "visit", params: ["f64"], returns: "void", lifetime: "call" } },
          ],
          returns: "void",
        },
      ],
    },
    message: "must be one of",
  },
  {
    name: "an orphaned context",
    profile: {
      ffi_format: 2,
      functions: [
        { name: "visit", symbol: "sf_visit", params: [{ context: "visit" }], returns: "void" },
      ],
    },
    message: "has no matching callback",
  },
  {
    name: "a context present on only one side",
    profile: {
      ffi_format: 2,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: {
                id: "visit",
                params: ["f64", { context: "visit" }],
                returns: "void",
                lifetime: "call",
              },
            },
          ],
          returns: "void",
        },
      ],
    },
    message: "exactly once in both",
  },
  {
    name: "a retained callback lifetime",
    profile: {
      ffi_format: 2,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: { id: "visit", params: ["f64"], returns: "void", lifetime: "retained" },
            },
          ],
          returns: "void",
        },
      ],
    },
    message: "value 'retained' requires ffi_format 4",
  },
  {
    name: "a format 3 callback class in format 2",
    profile: {
      ffi_format: 2,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: { id: "visit", params: ["cstring"], returns: "void", lifetime: "call" },
            },
          ],
          returns: "void",
        },
      ],
    },
    message: "class 'cstring' requires ffi_format 3",
  },
  {
    name: "cstring as a callback return",
    profile: {
      ffi_format: 3,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: { id: "visit", params: [], returns: "cstring", lifetime: "call" },
            },
          ],
          returns: "void",
        },
      ],
    },
    message: "callback.returns' must be one of",
  },
  {
    name: "cstring as an outer parameter",
    profile: {
      ffi_format: 3,
      functions: [{ name: "visit", symbol: "sf_visit", params: ["cstring"], returns: "void" }],
    },
    message: "must be one of",
  },
  {
    name: "a release descriptor before format 4",
    profile: {
      ffi_format: 3,
      functions: [
        {
          name: "remove",
          symbol: "sf_remove",
          params: [{ callback: { release: "add:tick" } }],
          returns: "void",
        },
      ],
    },
    message: "callback.release' requires ffi_format 4",
  },
  {
    name: "a dangling retained release",
    profile: {
      ffi_format: 4,
      functions: [
        {
          name: "remove",
          symbol: "sf_remove",
          params: [{ callback: { release: "missing:tick" } }],
          returns: "void",
        },
      ],
    },
    message: "has no matching retained callback",
  },
  {
    name: "a release targeting a call-scoped callback",
    profile: {
      ffi_format: 4,
      functions: [
        {
          name: "add",
          symbol: "sf_add",
          params: [{ callback: { id: "tick", params: [], returns: "void", lifetime: "call" } }],
          returns: "void",
        },
        {
          name: "remove",
          symbol: "sf_remove",
          params: [{ callback: { release: "add:tick" } }],
          returns: "void",
        },
      ],
    },
    message: "targets a non-retained callback",
  },
  {
    name: "a release registered by the same call",
    profile: {
      ffi_format: 4,
      functions: [
        {
          name: "swap",
          symbol: "sf_swap",
          params: [
            { callback: { id: "tick", params: [], returns: "void", lifetime: "retained" } },
            { callback: { release: "swap:tick" } },
          ],
          returns: "void",
        },
      ],
    },
    message: "registered by the same call",
  },
  {
    name: "a foreign callback before format 5",
    profile: {
      ffi_format: 4,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: {
                id: "visit",
                params: [{ context: "visit" }],
                returns: "void",
                lifetime: "retained",
                invoke: "foreign",
              },
            },
            { context: "visit" },
          ],
          returns: "void",
        },
      ],
    },
    message: "value 'foreign' requires ffi_format 5",
  },
  {
    name: "a call-scoped foreign callback",
    profile: {
      ffi_format: 5,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: {
                id: "visit",
                params: [{ context: "visit" }],
                returns: "void",
                lifetime: "call",
                invoke: "foreign",
              },
            },
            { context: "visit" },
          ],
          returns: "void",
        },
      ],
    },
    message: "requires lifetime 'retained'",
  },
  {
    name: "a value-returning foreign callback",
    profile: {
      ffi_format: 5,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: {
                id: "visit",
                params: [{ context: "visit" }],
                returns: "f64",
                lifetime: "retained",
                invoke: "foreign",
              },
            },
            { context: "visit" },
          ],
          returns: "void",
        },
      ],
    },
    message: "requires returns 'void'",
  },
  {
    name: "a context-free foreign callback",
    profile: {
      ffi_format: 5,
      functions: [
        {
          name: "visit",
          symbol: "sf_visit",
          params: [
            {
              callback: {
                id: "visit",
                params: ["f64"],
                returns: "void",
                lifetime: "retained",
                invoke: "foreign",
              },
            },
          ],
          returns: "void",
        },
      ],
    },
    message: "requires a context entry",
  },
  {
    name: "a release carrying its own signature",
    profile: {
      ffi_format: 4,
      functions: [
        {
          name: "remove",
          symbol: "sf_remove",
          params: [{ callback: { release: "add:tick", params: [] } }],
          returns: "void",
        },
      ],
    },
    message: "unknown field 'functions[0].params[0].callback.params'",
  },
])("manifest validation rejects $name", ({ name, profile, message }) => {
  const path = join(cacheRoot, `invalid-callback-${name.replaceAll(" ", "-")}.json`);
  mkdirSync(cacheRoot, { recursive: true });
  writeFileSync(path, JSON.stringify(profile));
  const result = loadFfiProfile(path);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe("SC5001");
    expect(result.diagnostics[0]?.message).toContain(message);
  }
});

test.each([
  {
    id: "called-signature",
    name: "a TypeScript signature that disagrees with the manifest",
    source: [
      "declare function nativeScale(value: string): number;",
      "console.log(nativeScale('21'));",
      "",
    ].join("\n"),
    code: "SC5003",
    message: "parameter 1",
  },
  {
    id: "called-optional-initializer",
    name: "an optional native call stored in an initializer",
    source: [
      "declare function nativeScale(value: number): number;",
      "const stored = nativeScale?.(21);",
      "console.log(stored);",
      "",
    ].join("\n"),
    code: "SC5003",
    message: "direct, non-generic calls only",
  },
  {
    id: "called-body",
    name: "an ordinary function body with a configured name",
    source: [
      "function nativeScale(value: number): number { return value; }",
      "console.log(nativeScale(21));",
      "",
    ].join("\n"),
    code: "SC5002",
    message: "signature-only",
  },
  {
    id: "unused-signature",
    name: "an unused TypeScript signature that disagrees with the manifest",
    source: ["declare function nativeScale(value: string): number;", "console.log('ok');", ""].join(
      "\n",
    ),
    code: "SC5003",
    message: "parameter 1",
  },
  {
    id: "never-parameter",
    name: "an uninhabited TypeScript parameter presented as a native ABI slot",
    source: ["declare function nativeScale(value: never): number;", "console.log('ok');", ""].join(
      "\n",
    ),
    code: "SC5003",
    message: "parameter 1 is 'never'",
  },
  {
    id: "never-return",
    name: "a TypeScript never return that the native function cannot uphold",
    source: ["declare function nativeScale(value: number): never;", "console.log('ok');", ""].join(
      "\n",
    ),
    code: "SC5003",
    message: "return type is 'never'",
  },
  {
    id: "narrow-return",
    name: "a narrowed TypeScript return that does not cover the native ABI domain",
    source: ["declare function nativeScale(value: number): 0;", "console.log('ok');", ""].join(
      "\n",
    ),
    code: "SC5003",
    message: "may supply any number",
  },
])("rejects $name", async ({ id, source, code, message }) => {
  const outDir = join(cacheRoot, `reject-${id}`);
  mkdirSync(outDir, { recursive: true });
  const entry = join(outDir, "main.ts");
  const profilePath = join(outDir, "profile.json");
  writeFileSync(entry, source);
  writeFileSync(
    profilePath,
    JSON.stringify({
      ffi_format: 1,
      functions: [
        {
          name: "nativeScale",
          symbol: "sf_scale",
          params: ["f64"],
          returns: "f64",
        },
      ],
    }),
  );
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "never"),
    ffiProfilePath: profilePath,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe(code);
    expect(result.diagnostics[0]?.message).toContain(message);
  }
});

test("a shared manifest may list bindings this program does not declare", async () => {
  const outDir = join(cacheRoot, "unused-binding");
  mkdirSync(outDir, { recursive: true });
  const entry = join(outDir, "main.ts");
  const profilePath = join(outDir, "profile.json");
  writeFileSync(entry, "console.log('ok');\n");
  writeFileSync(
    profilePath,
    JSON.stringify({
      ffi_format: 1,
      functions: [{ name: "nativeScale", symbol: "sf_scale", params: ["f64"], returns: "f64" }],
    }),
  );
  // IR emission types and lowers the program without a native toolchain, so
  // this covers the diagnostic path the build's warning rides on.
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "main.ir.json"),
    outputKind: "ir",
    ffiProfilePath: profilePath,
  });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.warnings?.map((warning) => warning.code)).toEqual(["SC5005"]);
    expect(result.warnings?.[0]?.message).toContain("not declared");
  }
});

test.each([
  { id: "number-literal", type: "0", nativeClass: "f64", domain: "number", prefix: null },
  {
    id: "numeric-enum",
    type: "NativeValue",
    nativeClass: "f64",
    domain: "number",
    prefix: "enum NativeValue { Zero }",
  },
  { id: "never", type: "never", nativeClass: "f64", domain: "number", prefix: null },
  { id: "boolean-literal", type: "true", nativeClass: "bool", domain: "boolean", prefix: null },
  { id: "string-literal", type: '"fixed"', nativeClass: "cstring", domain: "string", prefix: null },
  {
    id: "span-string-literal",
    type: '"fixed"',
    nativeClass: "string",
    domain: "string",
    prefix: null,
  },
])(
  "rejects a narrowed $id native-to-script callback parameter",
  async ({ id, type, nativeClass, domain, prefix }) => {
    const outDir = join(cacheRoot, `reject-callback-${id}`);
    mkdirSync(outDir, { recursive: true });
    const entry = join(outDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    writeFileSync(
      entry,
      [
        ...(prefix === null ? [] : [prefix]),
        `declare function nativeVisit(callback: (value: ${type}) => void): void;`,
        "console.log('ok');",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profilePath,
      JSON.stringify({
        ffi_format: nativeClass === "cstring" || nativeClass === "string" ? 3 : 2,
        functions: [
          {
            name: "nativeVisit",
            symbol: "sf_visit",
            params: [
              {
                callback: {
                  id: "visit",
                  params: [nativeClass],
                  returns: "void",
                  lifetime: "call",
                },
              },
            ],
            returns: "void",
          },
        ],
      }),
    );

    const result = await compile(entry, {
      outDir,
      outPath: join(outDir, "program"),
      ffiProfilePath: profilePath,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]?.code).toBe("SC5003");
      expect(result.diagnostics[0]?.message).toContain(`callback 'visit' parameter 1 is '${type}'`);
      expect(result.diagnostics[0]?.message).toContain(`declare it as '${domain}'`);
    }
  },
);

describe.each(["llvm"] as const)("FFI binding identity, %s backend", (backend) => {
  test("a local same-named function remains ordinary TypeScript with Node-byte parity", async () => {
    const outDir = join(cacheRoot, `shadow-${backend}`);
    mkdirSync(outDir, { recursive: true });
    // Node 24 deliberately refuses its built-in TypeScript stripping for
    // files below node_modules, where this suite keeps compiler artifacts.
    // Keep the reference input in the OS temp tree and only outputs/cache in
    // node_modules.
    const sourceDir = mkdtempSync(join(tmpdir(), "scriptc-ffi-shadow-"));
    const entry = join(sourceDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    try {
      writeFileSync(
        entry,
        [
          "declare function nativeScale(value: number): number;",
          "function localUse(): number {",
          "  function nativeScale(value: number): number { return value + 1; }",
          "  const stored = nativeScale(21);",
          "  return stored;",
          "}",
          "console.log(localUse());",
          "",
        ].join("\n"),
      );
      writeFileSync(
        profilePath,
        JSON.stringify({
          ffi_format: 1,
          functions: [
            {
              name: "nativeScale",
              symbol: "sf_scale",
              params: ["f64"],
              returns: "f64",
            },
          ],
          libraries: [nativeArchive()],
        }),
      );

      const result = await compile(entry, {
        outDir,
        outPath: join(outDir, "program"),
        backend,
        sanitize,
        ffiProfilePath: profilePath,
      });
      if (!result.ok) {
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      }

      const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
      const native = spawnSync(result.binaryPath, [], { encoding: "utf8" });
      expect({
        stdout: native.stdout,
        stderr: native.stderr,
        status: native.status,
      }).toEqual({
        stdout: node.stdout,
        stderr: node.stderr,
        status: node.status,
      });
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
    }
  });
});

describe.each(["llvm"] as const)("retained FFI at process exit, %s backend", (backend) => {
  test("process 'exit' listeners can release retained registrations after a normal loop drain", async () => {
    const outDir = join(cacheRoot, `retained-exit-listener-${backend}`);
    mkdirSync(outDir, { recursive: true });
    const entry = join(outDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    writeFileSync(
      entry,
      [
        "declare function nativeRetainedAdd(callback: (value: number) => void): void;",
        "declare function nativeRetainedRemove(callback: (value: number) => void): void;",
        // The callback deliberately lives in a FUNCTION-LOCAL const, not at
        // module scope: a module-level const arrow is a refcounted func
        // global and a declared function used as a value is an interned fn
        // value — either makes needsRelease true, and the old
        // `usesEvents && needsRelease` gate ran exit listeners inline
        // whenever globals needed releasing, passing this test by
        // accident. A local closure captured by the listener leaves the
        // program with NOTHING to release, pinning the actual fix: a
        // retained descriptor alone must run 'exit' listeners inline,
        // before the atexit FFI ledger sweep drops the registration the
        // listener releases. (Event programs with no refcounted globals
        // and no retained FFI keep the atexit listener path.)
        "function main() {",
        "  const tick = (_value: number) => {};",
        "  nativeRetainedAdd(tick);",
        "  process.on('exit', () => {",
        "    nativeRetainedRemove(tick);",
        "    console.log('released-at-exit');",
        "  });",
        // Force the event loop to run via a timer, NOT a top-level await:
        // an async module init caches its promise in a refcounted global,
        // which would flip needsRelease back to true and un-pin the gate.
        "  setTimeout(() => {}, 0);",
        "}",
        "main();",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profilePath,
      JSON.stringify({
        ffi_format: 4,
        functions: [
          {
            name: "nativeRetainedAdd",
            symbol: "sf_retained_add",
            params: [
              {
                callback: {
                  id: "tick",
                  params: ["f64", { context: "tick" }],
                  returns: "void",
                  lifetime: "retained",
                },
              },
              { context: "tick" },
            ],
            returns: "void",
          },
          {
            name: "nativeRetainedRemove",
            symbol: "sf_retained_remove",
            params: [
              { callback: { release: "nativeRetainedAdd:tick" } },
              {
                context: "nativeRetainedAdd:tick",
              },
            ],
            returns: "void",
          },
        ],
        libraries: [nativeArchive()],
      }),
    );
    const result = await compile(entry, {
      outDir,
      outPath: join(outDir, "program"),
      backend,
      sanitize,
      ffiProfilePath: profilePath,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("released-at-exit\n");
  });
});

describe.each(["llvm"] as const)("retained FFI release traps, %s backend", (backend) => {
  test("releasing a closure that was never registered traps precisely", async () => {
    const outDir = join(cacheRoot, `retained-missing-${backend}`);
    mkdirSync(outDir, { recursive: true });
    const entry = join(outDir, "main.ts");
    const profilePath = join(outDir, "profile.json");
    writeFileSync(
      entry,
      [
        "declare function nativeRetainedAdd(callback: (value: number) => void): void;",
        "declare function nativeRetainedRemove(callback: (value: number) => void): void;",
        "const registered = (_value: number) => {};",
        "const missing = (_value: number) => {};",
        "nativeRetainedAdd(registered);",
        "nativeRetainedRemove(missing);",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profilePath,
      JSON.stringify({
        ffi_format: 4,
        functions: [
          {
            name: "nativeRetainedAdd",
            symbol: "sf_retained_add",
            params: [
              {
                callback: {
                  id: "tick",
                  params: ["f64", { context: "tick" }],
                  returns: "void",
                  lifetime: "retained",
                },
              },
              { context: "tick" },
            ],
            returns: "void",
          },
          {
            name: "nativeRetainedRemove",
            symbol: "sf_retained_remove",
            params: [
              { callback: { release: "nativeRetainedAdd:tick" } },
              {
                context: "nativeRetainedAdd:tick",
              },
            ],
            returns: "void",
          },
        ],
        libraries: [nativeArchive()],
      }),
    );
    const result = await compile(entry, {
      outDir,
      outPath: join(outDir, "program"),
      backend,
      sanitize,
      ffiProfilePath: profilePath,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(
      "scriptc: releasing a native callback registration that does not exist",
    );
  });
});

test("retained callback calls reject function adapters that would change identity", async () => {
  const outDir = join(cacheRoot, "retained-adapter-identity");
  mkdirSync(outDir, { recursive: true });
  const entry = join(outDir, "main.ts");
  const profilePath = join(outDir, "profile.json");
  writeFileSync(
    entry,
    [
      "declare function nativeRetainedRawSet(callback: (value: number) => void): void;",
      "const returnsNumber = (value: number) => value;",
      "nativeRetainedRawSet(returnsNumber);",
      "",
    ].join("\n"),
  );
  writeFileSync(
    profilePath,
    JSON.stringify({
      ffi_format: 4,
      functions: [
        {
          name: "nativeRetainedRawSet",
          symbol: "sf_retained_raw_set",
          params: [
            {
              callback: {
                id: "raw",
                params: ["f64"],
                returns: "void",
                lifetime: "retained",
              },
            },
          ],
          returns: "void",
        },
      ],
      libraries: [nativeArchive()],
    }),
  );
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "program"),
    ffiProfilePath: profilePath,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe("SC5003");
    expect(result.diagnostics[0]?.message).toContain("would change its release identity");
  }
});

// An inline function literal mints a fresh closure at every evaluation,
// so at a RELEASE site it is a pointer no registration holds — a
// guaranteed runtime trap, refused at compile time. Registration sites
// still accept literals (a permanent registration the exit teardown
// releases — the live-at-exit shape in tests/ffi/main.ts).
test("retained release calls reject an inline function literal", async () => {
  const outDir = join(cacheRoot, "retained-inline-literal-release");
  mkdirSync(outDir, { recursive: true });
  const entry = join(outDir, "main.ts");
  const profilePath = join(outDir, "profile.json");
  writeFileSync(
    entry,
    [
      "declare function nativeRetainedAdd(callback: (value: number) => void): void;",
      "declare function nativeRetainedRemove(callback: (value: number) => void): void;",
      "function tick(_value: number) {}",
      "nativeRetainedAdd(tick);",
      "nativeRetainedRemove((_value: number) => {});",
      "",
    ].join("\n"),
  );
  writeFileSync(
    profilePath,
    JSON.stringify({
      ffi_format: 4,
      functions: [
        {
          name: "nativeRetainedAdd",
          symbol: "sf_retained_add",
          params: [
            {
              callback: {
                id: "tick",
                params: ["f64", { context: "tick" }],
                returns: "void",
                lifetime: "retained",
              },
            },
            { context: "tick" },
          ],
          returns: "void",
        },
        {
          name: "nativeRetainedRemove",
          symbol: "sf_retained_remove",
          params: [
            { callback: { release: "nativeRetainedAdd:tick" } },
            {
              context: "nativeRetainedAdd:tick",
            },
          ],
          returns: "void",
        },
      ],
      libraries: [nativeArchive()],
    }),
  );
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "program"),
    ffiProfilePath: profilePath,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe("SC5003");
    expect(result.diagnostics[0]?.message).toContain("cannot be an inline function value");
  }
});

test("a missing FFI symbol is an SC5004 diagnostic, not a rejected compile", async () => {
  const outDir = join(cacheRoot, "missing-symbol");
  mkdirSync(outDir, { recursive: true });
  const entry = join(outDir, "main.ts");
  const profilePath = join(outDir, "profile.json");
  const missingSymbol = "sf_symbol_that_does_not_exist";
  writeFileSync(
    entry,
    [
      "declare function nativeScale(value: number): number;",
      "console.log(nativeScale(21));",
      "",
    ].join("\n"),
  );
  writeFileSync(
    profilePath,
    JSON.stringify({
      ffi_format: 1,
      functions: [
        {
          name: "nativeScale",
          symbol: missingSymbol,
          params: ["f64"],
          returns: "f64",
        },
      ],
      libraries: [nativeArchive()],
    }),
  );

  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "program"),
    sanitize,
    ffiProfilePath: profilePath,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe("SC5004");
    expect(result.diagnostics[0]?.message).toContain(missingSymbol);
    expect(result.diagnostics[0]?.message).not.toContain("CcCompileError");
  }
});

test("an unused manifest name does not claim a scoped function of the same name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ffi-unused-name-"));
  const entry = join(dir, "main.ts");
  const profile = join(dir, "profile.json");
  try {
    writeFileSync(
      entry,
      [
        "function outer(): void {",
        '  function guard(): void { throw new Error("denied"); }',
        "  guard();",
        "}",
        "outer();",
        "",
      ].join("\n"),
    );
    writeFileSync(
      profile,
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "guard", symbol: "guard", params: [], returns: "void" }],
        libraries: [],
        system_libraries: [],
      }),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize,
      ffiProfilePath: profile,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    // The manifest entry is unused capacity; the call resolves to the
    // program's own function and must run, reaching the uncaught throw.
    const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("Error: denied");
    expect(run.status).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a scoped overload set named by an unused entry keeps its implementation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ffi-overload-name-"));
  const entry = join(dir, "main.ts");
  const profile = join(dir, "profile.json");
  try {
    writeFileSync(
      profile,
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "guard", symbol: "guard", params: ["string"], returns: "void" }],
        libraries: [],
        system_libraries: [],
      }),
    );
    writeFileSync(
      entry,
      [
        "function outer(): void {",
        "  function guard(x: string): void;",
        '  function guard(x: string): void { throw new Error("denied"); }',
        '  guard("x");',
        "}",
        "outer();",
        "",
      ].join("\n"),
    );
    const scoped = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize,
      ffiProfilePath: profile,
    });
    if (!scoped.ok) {
      throw new Error(scoped.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    // The overload set has an implementation, so the entry binds nothing and
    // the call must reach the program's own function.
    const run = spawnSync(scoped.binaryPath, [], { encoding: "utf8" });
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("Error: denied");
    expect(run.status).not.toBe(0);

    // The same overload set at module scope is a diagnosed binding
    // collision, not an unused entry.
    writeFileSync(
      entry,
      [
        "function guard(x: string): void;",
        'function guard(x: string): void { throw new Error("denied"); }',
        'guard("x");',
        "",
      ].join("\n"),
    );
    const top = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize,
      ffiProfilePath: profile,
    });
    expect(top.ok).toBe(false);
    if (!top.ok) expect(top.diagnostics.map((d) => d.code)).toContain("SC5002");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a used manifest binding still intercepts its call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ffi-used-binding-"));
  const entry = join(dir, "main.ts");
  const profile = join(dir, "profile.json");
  try {
    writeFileSync(
      entry,
      "declare function nativeScale(value: number): number;\nconsole.log(nativeScale(21));\n",
    );
    writeFileSync(
      profile,
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "nativeScale", symbol: "sf_scale", params: ["f64"], returns: "f64" }],
        libraries: [nativeArchive()],
        system_libraries: [],
      }),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize,
      ffiProfilePath: profile,
    });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    expect(execFileSync(result.binaryPath, [], { encoding: "utf8" })).toBe("42\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
// The sanitized lane compiles the generated C with -std=c11, which OpenCL
// sources reject; the executable cache only exists on the plain lane.
test.skipIf(sanitize)(
  "a header behind a compiled link input stays out of the executable cache",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-link-source-cache-"));
    const header = join(dir, "value.h");
    const source = join(dir, "extra.cl");
    const entry = join(dir, "main.ts");
    const profile = join(dir, "profile.json");
    const outPath = join(dir, "program");
    const oldCache = process.env["SCRIPTC_CACHE_DIR"];
    const oldNoCache = process.env["SCRIPTC_NO_CACHE"];
    try {
      process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
      delete process.env["SCRIPTC_NO_CACHE"];
      writeFileSync(header, "#define VALUE 41\n");
      writeFileSync(source, '#include "value.h"\nint header_value(void) { return VALUE + 1; }\n');
      writeFileSync(
        entry,
        "declare function headerValue(): number;\nconsole.log(headerValue());\n",
      );
      writeFileSync(
        profile,
        JSON.stringify({
          ffi_format: 1,
          functions: [{ name: "headerValue", symbol: "header_value", params: [], returns: "i32" }],
          libraries: [source],
          system_libraries: [],
        }),
      );
      const build = async (): Promise<string> => {
        const result = await compile(entry, {
          outDir: dir,
          outPath,
          sanitize,
          ffiProfilePath: profile,
        });
        if (!result.ok) {
          throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
        }
        return execFileSync(result.binaryPath, [], { encoding: "utf8" }).trim();
      };
      expect(await build()).toBe("42");
      // The driver compiles the .cl input at link time and reads this header,
      // which the link's own trace does not name. A cached executable would
      // keep the first value.
      writeFileSync(header, "#define VALUE 40\n");
      expect(await build()).toBe("41");
    } finally {
      if (oldCache === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
      else process.env["SCRIPTC_CACHE_DIR"] = oldCache;
      if (oldNoCache === undefined) delete process.env["SCRIPTC_NO_CACHE"];
      else process.env["SCRIPTC_NO_CACHE"] = oldNoCache;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("an unused manifest name does not claim an aliased builtin import", async () => {
  const root = mkdtempSync(join(tmpdir(), "scriptc-ffi-aliased-import-"));
  try {
    const cases: { name: string; files: Record<string, string> }[] = [
      {
        name: "named-alias",
        files: {
          "main.ts": 'import { ok as checkAuth } from "node:assert";\ncheckAuth(false);\n',
        },
      },
      {
        name: "reexported-alias",
        files: {
          "mid.ts": 'export { ok as checkAuth } from "node:assert";\n',
          "main.ts": 'import { checkAuth } from "./mid.ts";\ncheckAuth(false);\n',
        },
      },
      {
        name: "namespace-member",
        files: {
          "main.ts": 'import * as assert from "node:assert";\nassert.ok(false);\n',
        },
      },
      {
        name: "default-alias",
        files: {
          "main.ts": 'import checkAuth from "node:assert";\ncheckAuth(false);\n',
        },
      },
    ];
    for (const entryCase of cases) {
      const dir = join(root, entryCase.name);
      mkdirSync(dir, { recursive: true });
      for (const [file, text] of Object.entries(entryCase.files)) {
        writeFileSync(join(dir, file), text);
      }
      assertUnusedEntry(dir);
      const result = await compile(join(dir, "main.ts"), {
        outDir: dir,
        outPath: join(dir, "program"),
        sanitize,
        ffiProfilePath: join(dir, "profile.json"),
      });
      if (!result.ok) {
        throw new Error(
          `${entryCase.name}: ` +
            result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
        );
      }
      // The entry is unused capacity; the call must reach the imported
      // function and fail the assertion, exactly as Node does.
      const run = spawnSync(result.binaryPath, [], { encoding: "utf8" });
      expect(run.stdout, entryCase.name).toBe("");
      expect(run.stderr, entryCase.name).toContain("AssertionError");
      expect(run.status, entryCase.name).not.toBe(0);
      const oracle = spawnSync(process.execPath, ["--no-warnings", join(dir, "main.ts")], {
        encoding: "utf8",
      });
      expect(oracle.status, entryCase.name).not.toBe(0);
      expect(oracle.stdout, entryCase.name).toBe("");
      expect(oracle.stderr, entryCase.name).toContain("AssertionError");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function assertUnusedEntry(dir: string): void {
  writeFileSync(
    join(dir, "profile.json"),
    JSON.stringify({
      ffi_format: 1,
      functions: [{ name: "checkAuth", symbol: "checkAuth", params: [], returns: "void" }],
      libraries: [],
      system_libraries: [],
    }),
  );
}
