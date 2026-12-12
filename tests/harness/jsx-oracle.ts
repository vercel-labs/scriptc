import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import ts5 from "typescript5";
import { jsxEmitPlan, jsxPragmas } from "../../packages/compiler/src/frontend/jsx-source.js";

/** `// @tsc-jsx` in a directory program's main.ts head: Node cannot run
 * .tsx or .jsx modules, so the oracle runs TypeScript's own emit of the
 * program. Every .ts, .tsx, .js and .jsx file of the directory is transpiled
 * (target ES2022, ES modules) with the jsx options of the directory's
 * tsconfig.json, .ts, .tsx and .jsx files becoming .js, and package.json import
 * and export targets renamed alike; other files are copied.
 * The result lives in a directory under the test cache keyed by the program
 * bytes and the typescript version.
 *
 * `// @tsc-emit` in the same place: the program is written for tsc, not for
 * Node's type stripping (its tsconfig.json does not set
 * `verbatimModuleSyntax`, so tsc drops the imports it never uses as values).
 * The oracle runs what the project's own build runs: tsc's emit of the whole
 * directory under its tsconfig.json, type-directed, in the module format the
 * tsconfig selects. */
export function wantsTscOracle(head: readonly string[]): boolean {
  return head.some((line) => /^\/\/ @tsc-(?:jsx|emit)\s*$/.test(line));
}

function wantsTscEmit(file: string): boolean {
  return readFileSync(file, "utf8")
    .split("\n", 2)
    .some((line) => /^\/\/ @tsc-emit\s*$/.test(line));
}

/** The oracle entry (`main.js` of the emitted program) for `file`. */
export function tscOracleEntry(file: string, cacheDir: string): string {
  return wantsTscEmit(file)
    ? tscEmitOracleEntry(file, cacheDir)
    : tscJsxOracleEntry(file, cacheDir);
}

/** tsc's emit of the program's directory under its own tsconfig.json: the
 * TypeScript sources the config names are compiled as one program (so the
 * emit elides imports with the checker's answers, as `tsc -p` does) and
 * every other file is copied beside the output. A program tsc reports
 * errors for has no oracle: the project's own build would not ship it. */
function tscEmitOracleEntry(file: string, cacheDir: string): string {
  const root = dirname(file);
  const files = listFiles(root);
  const hash = createHash("sha256").update("emit\0").update(ts5.version);
  for (const path of files)
    hash.update("\0").update(relative(root, path)).update("\0").update(readFileSync(path));
  const dir = join(cacheDir, `tsc-oracle-${hash.digest("hex").slice(0, 16)}`);
  const entry = join(dir, "main.js");
  if (existsSync(entry)) return entry;
  const staging = `${dir}.${process.pid}.tmp`;
  rmSync(staging, { recursive: true, force: true });
  const configPath = join(root, "tsconfig.json");
  const parsed = ts5.parseJsonConfigFileContent(
    ts5.readConfigFile(configPath, ts5.sys.readFile).config ?? {},
    ts5.sys,
    root,
  );
  const program = ts5.createProgram(parsed.fileNames, {
    ...parsed.options,
    noEmit: false,
    noEmitOnError: false,
    declaration: false,
    sourceMap: false,
    incremental: false,
    composite: false,
    rootDir: root,
    outDir: staging,
  });
  const errors = ts5
    .getPreEmitDiagnostics(program)
    .filter((d) => d.category === ts5.DiagnosticCategory.Error);
  if (errors.length > 0)
    throw new Error(
      `// @tsc-emit: tsc rejects ${relative(process.cwd(), root)}: ${ts5.flattenDiagnosticMessageText(errors[0]!.messageText, "\n")}`,
    );
  program.emit();
  const compiled = new Set(parsed.fileNames);
  for (const path of files) {
    if (compiled.has(path) || path === configPath) continue;
    const target = join(staging, relative(root, path));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(path, target);
  }
  // Atomic publish, as for the JSX oracle.
  try {
    renameSync(staging, dir);
  } catch {
    rmSync(staging, { recursive: true, force: true });
  }
  return entry;
}

/** The JSX runtime pragmas of a file: `@jsx`, `@jsxFrag`,
 * `@jsxImportSource` and `@jsxRuntime`. */
const JSX_PRAGMA = /@(?:jsxImportSource|jsxRuntime|jsxFrag|jsx)(?![\w$])/gi;

/** The tsconfig spelling of each TypeScript 5 jsx setting, for the
 * compiler's plan. */
const JSX_NAMES: Record<number, string> = {
  [ts5.JsxEmit.Preserve]: "preserve",
  [ts5.JsxEmit.ReactNative]: "react-native",
  [ts5.JsxEmit.React]: "react",
  [ts5.JsxEmit.ReactJSX]: "react-jsx",
  [ts5.JsxEmit.ReactJSXDev]: "react-jsxdev",
};

/** The JSX oracle entry (`main.js` of the transpiled program) for `file`. */
function tscJsxOracleEntry(file: string, cacheDir: string): string {
  const root = dirname(file);
  const files = listFiles(root);
  const hash = createHash("sha256").update("jsx-oracle-v3").update(ts5.version);
  for (const path of files)
    hash.update("\0").update(relative(root, path)).update("\0").update(readFileSync(path));
  const dir = join(cacheDir, `jsx-oracle-${hash.digest("hex").slice(0, 16)}`);
  const entry = join(dir, "main.js");
  if (existsSync(entry)) return entry;
  const configPath = join(root, "tsconfig.json");
  const config = existsSync(configPath)
    ? ts5.parseJsonConfigFileContent(
        ts5.readConfigFile(configPath, ts5.sys.readFile).config ?? {},
        ts5.sys,
        root,
      ).options
    : {};
  const compilerOptions: ts5.CompilerOptions = {
    target: ts5.ScriptTarget.ES2022,
    module: ts5.ModuleKind.ESNext,
  };
  // Atomic publish: build beside the final directory, then rename it into
  // place; a concurrent suite that wins the rename leaves the same content.
  const staging = `${dir}.${process.pid}.tmp`;
  rmSync(staging, { recursive: true, force: true });
  for (const path of files) {
    const target = join(staging, relative(root, path));
    mkdirSync(dirname(target), { recursive: true });
    if (/\.(?:[cm]?ts|tsx|jsx?|[cm]js)$/.test(path) && !/\.d\.[cm]?ts$/.test(path)) {
      const source = oracleFile(readFileSync(path, "utf8"), config);
      const output = ts5.transpileModule(source.text, {
        compilerOptions: { ...compilerOptions, ...source.jsx },
        fileName: path,
      }).outputText;
      writeFileSync(
        target
          .replace(/\.(?:ts|tsx|jsx)$/, ".js")
          .replace(/\.mts$/, ".mjs")
          .replace(/\.cts$/, ".cjs"),
        output,
      );
    } else if (/(^|\/)package\.json$/.test(path)) {
      // Import and export targets follow their files: .ts, .tsx and .jsx
      // become .js.
      const renamed = (value: unknown): unknown =>
        typeof value === "string"
          ? /\.d\.[cm]?ts$/.test(value)
            ? value
            : value
                .replace(/\.(?:ts|tsx|jsx)$/, ".js")
                .replace(/\.mts$/, ".mjs")
                .replace(/\.cts$/, ".cjs")
          : Array.isArray(value)
            ? value.map(renamed)
            : value !== null && typeof value === "object"
              ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renamed(item)]))
              : value;
      writeFileSync(
        target,
        `${JSON.stringify(renamed(JSON.parse(readFileSync(path, "utf8"))), null, 2)}\n`,
      );
    } else {
      copyFileSync(path, target);
    }
  }
  if (!existsSync(join(staging, "package.json")))
    writeFileSync(join(staging, "package.json"), '{ "type": "module" }\n');
  try {
    renameSync(staging, dir);
  } catch {
    rmSync(staging, { recursive: true, force: true });
  }
  return entry;
}

/** The jsx options to transpile one file with, and the text to transpile:
 * the compiler's own plan for the file decides its runtime, and the runtime
 * pragmas are blanked so TypeScript 5 cannot re-read them and override that
 * plan. Every offset and line of the source stays where it was. */
function oracleFile(
  text: string,
  config: ts5.CompilerOptions,
): { text: string; jsx: ts5.CompilerOptions } {
  const name = config.jsx === undefined ? undefined : JSX_NAMES[config.jsx];
  if (name === undefined)
    return {
      text,
      jsx: {
        jsx: config.jsx,
        jsxFactory: config.jsxFactory,
        jsxFragmentFactory: config.jsxFragmentFactory,
        jsxImportSource: config.jsxImportSource,
        reactNamespace: config.reactNamespace,
      },
    };
  const plan = jsxEmitPlan(
    {
      jsx: name,
      jsxFactory: config.jsxFactory,
      jsxFragmentFactory: config.jsxFragmentFactory,
      jsxImportSource: config.jsxImportSource,
      reactNamespace: config.reactNamespace,
    },
    jsxPragmas(text),
  );
  return {
    text: blankJsxPragmas(text),
    jsx:
      plan.runtime === "automatic"
        ? {
            jsx: plan.development ? ts5.JsxEmit.ReactJSXDev : ts5.JsxEmit.ReactJSX,
            jsxImportSource: plan.importSource,
          }
        : {
            jsx: ts5.JsxEmit.React,
            jsxFactory: plan.factory,
            jsxFragmentFactory: plan.fragment,
          },
  };
}

/** The text with every JSX runtime pragma name in its leading comments
 * blanked: TypeScript 5 then emits the options it is handed instead of
 * reparsing those pragmas with a rule of its own. */
function blankJsxPragmas(text: string): string {
  const blank = (segment: string): string =>
    segment.replace(JSX_PRAGMA, (match) => " ".repeat(match.length));
  let out = "";
  let copied = 0;
  let i = text.startsWith("#!") ? Math.max(text.indexOf("\n"), 0) : 0;
  while (i < text.length) {
    if (text.startsWith("//", i)) {
      const end = text.slice(i).search(/[\r\n\u2028\u2029]/);
      const stop = end < 0 ? text.length : i + end;
      out += text.slice(copied, i) + blank(text.slice(i, stop));
      copied = stop;
      i = stop;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(copied, i) + blank(text.slice(i, stop));
      copied = stop;
      i = stop;
    } else if (/[\s\uFEFF]/.test(text[i]!)) {
      i++;
    } else {
      break;
    }
  }
  return out + text.slice(copied);
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) out.push(path);
    }
  };
  visit(root);
  return out;
}
