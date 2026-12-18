/* Terminal rendering: file:line:col, a hand-rolled code frame with ±1 line
 * of context and a ^~~~ underline sized to the span, optional hint line,
 * and the optional attributed profile-note line after it. A source line
 * longer than FRAME_MAX_WIDTH (minified sources) shows a window of that
 * width around the diagnostic's column, with "…" where text is cut.
 */
import { isNodeIslandNoteCode, isNodeIslandNoticeCode } from "./envelope.js";
import { isTypePatchCode, type ScrDiagnostic } from "./diagnostic.js";

export interface RenderOptions {
  color?: boolean;
}

interface SourceLookup {
  /** Full text of the file the diagnostic points into. */
  text: string;
  /** The text's lines and their start offsets; computed from `text` when
   * absent. renderDiagnostics computes them once per file. */
  index?: LineIndex;
}

interface LineIndex {
  lines: string[];
  lineStarts: number[];
}

/** Frame lines longer than this many characters show a window of it. */
const FRAME_MAX_WIDTH = 400;
/** Characters a windowed frame keeps before the diagnostic's column. */
const FRAME_LEAD = 120;

function lineIndex(text: string): LineIndex {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }
  return { lines: text.split("\n"), lineStarts };
}

/** How many characters of the source-shadow ranges in `inserted` fall inside
 * [from, to), so a column can be counted over the file as written. */
function insertedIn(
  inserted: readonly (readonly [start: number, length: number])[],
  from: number,
  to: number,
): number {
  let n = 0;
  for (const [start, length] of inserted)
    n += Math.max(0, Math.min(to, start + length) - Math.max(from, start));
  return n;
}

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

export function renderDiagnostic(
  diag: ScrDiagnostic,
  source: SourceLookup | undefined,
  opts: RenderOptions = {},
): string {
  const c = (code: string, s: string) => (opts.color ? code + s + RESET : s);
  const out: string[] = [];

  let lineNum = 1;
  let colNum = 1;
  const frame: string[] = [];

  if (source) {
    const { lines, lineStarts } = source.index ?? lineIndex(source.text);
    // the last line starting at or before the diagnostic
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= diag.loc.start) lo = mid;
      else hi = mid - 1;
    }
    lineNum = lo + 1;
    // What a source shadow inserted into the frame's lines is left out: the
    // column and the lines are the file's as written.
    const inserted = diag.inserted ?? [];
    const written = (n: number): string | undefined => {
      let text = lines[n - 1];
      if (text === undefined || inserted.length === 0) return text;
      const lineStart = lineStarts[n - 1]!;
      for (let i = inserted.length - 1; i >= 0; i--) {
        const from = inserted[i]![0] - lineStart;
        const to = from + inserted[i]![1];
        if (from >= 0 && to <= text.length) text = text.slice(0, from) + text.slice(to);
      }
      return text;
    };
    // A diagnostic can point before the file's first character (a synthetic
    // -1 offset), which puts its one-based column at 0: the header and the
    // frame both start at column 1.
    colNum = Math.max(
      1,
      diag.loc.start - lineStarts[lo]! - insertedIn(inserted, lineStarts[lo]!, diag.loc.start) + 1,
    );
    const spanLength =
      diag.loc.end - diag.loc.start - insertedIn(inserted, diag.loc.start, diag.loc.end);

    const lineText = written(lineNum) ?? "";
    // The window every frame line shows: the whole line, or for a long
    // line FRAME_MAX_WIDTH characters starting FRAME_LEAD before the column.
    const windowStart =
      lineText.length > FRAME_MAX_WIDTH
        ? Math.max(0, Math.min(colNum - 1 - FRAME_LEAD, lineText.length - FRAME_MAX_WIDTH))
        : 0;
    const shown = (text: string): string => {
      if (windowStart === 0 && text.length <= FRAME_MAX_WIDTH) return text;
      const end = windowStart + FRAME_MAX_WIDTH;
      return (
        (windowStart > 0 ? "…" : "") + text.slice(windowStart, end) + (text.length > end ? "…" : "")
      );
    };
    const gutterWidth = String(Math.min(lineNum + 1, lines.length)).length;
    const emitLine = (n: number) => {
      const text = written(n);
      if (text === undefined) return;
      frame.push(c(DIM, `  ${String(n).padStart(gutterWidth)} | `) + shown(text));
    };
    emitLine(lineNum - 1);
    emitLine(lineNum);
    const caretCol = Math.max(0, colNum - 1 - windowStart + (windowStart > 0 ? 1 : 0));
    const visibleEnd =
      windowStart === 0 && lineText.length <= FRAME_MAX_WIDTH
        ? lineText.length
        : Math.min(lineText.length, windowStart + FRAME_MAX_WIDTH);
    const spanOnLine = Math.max(1, Math.min(spanLength, visibleEnd - (colNum - 1)));
    frame.push(
      c(DIM, `  ${" ".repeat(gutterWidth)} | `) +
        " ".repeat(caretCol) +
        c(
          diag.severity === "error"
            ? RED
            : isWarningCode(diag.code) || isNodeIslandNoticeCode(diag.code)
              ? YELLOW
              : RED,
          "^" + "~".repeat(spanOnLine - 1),
        ),
    );
    emitLine(lineNum + 1);
  }

  // Node island notices of a successful build: SC8020 warns, SC8001 and
  // SC8021 are notes.
  const note = isNodeIslandNoteCode(diag.code) && diag.severity !== "error";
  const warning = isWarningCode(diag.code) || diag.code === "SC8020" || diag.code === "SC8023";
  const severity = note
    ? c(CYAN, "note")
    : diag.severity === "error" || (diag.severity !== "warning" && !warning)
      ? c(RED, "error")
      : c(YELLOW, "warning");
  out.push(
    `${c(BOLD, `${diag.loc.file}:${lineNum}:${colNum}`)} - ${severity} ${c(BOLD, diag.code)}: ${diag.message}`,
  );
  if (frame.length) {
    out.push("", ...frame);
  }
  if (diag.hint) {
    out.push("", `  ${c(CYAN, "hint:")} ${diag.hint}`);
  }
  if (diag.note) {
    // Embedder-authored teaching text: its own attributed trailing line
    // (the text itself begins "from the '<profile>' profile:"), so the
    // tool's message and hint stay visibly the tool's.
    if (!diag.hint) out.push("");
    out.push(`  ${c(CYAN, "note:")} ${diag.note}`);
  }
  return out.join("\n");
}

export function renderDiagnostics(
  diags: ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
  opts: RenderOptions = {},
): string {
  const sorted = [...diags].sort(
    (a, b) => a.loc.file.localeCompare(b.loc.file) || a.loc.start - b.loc.start,
  );
  const indexes = new Map<string, LineIndex>();
  return sorted
    .map((d) => {
      const text = sourceTextByFile.get(d.loc.file);
      if (text === undefined) return renderDiagnostic(d, undefined, opts);
      let index = indexes.get(d.loc.file);
      if (index === undefined) {
        index = lineIndex(text);
        indexes.set(d.loc.file, index);
      }
      return renderDiagnostic(d, { text, index }, opts);
    })
    .join("\n\n");
}

/** Divergence warnings after a successful build: the rendered sites plus a
 * one-line count, on stderr. */
/** The warning severities: the divergence band (SC6xxx), where the program
 * compiles and the site can behave differently from Node, unknown settings
 * in the project's scriptc configuration (SC8004), which builds do not use,
 * a manifest binding the program does not declare (SC5005), and type patches
 * that did not apply (SC8030–SC8033). */
export function isWarningCode(code: string): boolean {
  return /^SC6\d{3}$/.test(code) || code === "SC8004" || code === "SC5005" || isTypePatchCode(code);
}

/** A build's type patch warnings (SC8030–SC8033). */
export function renderTypePatchWarnings(
  diags: readonly ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
  opts: RenderOptions = {},
): string {
  const n = diags.length;
  return (
    renderDiagnostics([...diags], sourceTextByFile, opts) +
    `\n\n${n} warning${n === 1 ? "" : "s"}: ${n === 1 ? "this type patch" : "these type patches"} did not apply as written; the build uses the package's own declarations there.`
  );
}

/** A build's SC8004 warnings: the unknown scriptc settings it ignored. */
export function renderConfigWarnings(
  diags: readonly ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
  opts: RenderOptions = {},
): string {
  const n = diags.length;
  return (
    renderDiagnostics([...diags], sourceTextByFile, opts) +
    `\n\n${n} warning${n === 1 ? "" : "s"}: the build does not use ${n === 1 ? "this setting" : "these settings"}; scriptc coverage reports Node islands once they are valid.`
  );
}

/** A build renders at most this many warnings with their source lines. A
 * large program can copy at hundreds of conversions (SC6001), and a wall
 * of frames hides the count that matters. */
export const WARNINGS_RENDERED = 25;

/** A build's SC6201 warning: the program fails at start-up, as under Node. */
export function renderStartupWarnings(
  diags: readonly ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
  opts: RenderOptions = {},
): string {
  const n = diags.length;
  return (
    renderDiagnostics([...diags], sourceTextByFile, opts) +
    `\n\n${n} warning${n === 1 ? "" : "s"}: the program compiled, but it fails at start-up, as it does under Node.`
  );
}

/** The deferred statements a build names (SC6015), one line each. These are
 * the statements that throw when the program reaches them; a program with
 * hundreds of deferred sites (a framework's untyped JavaScript) would bury
 * them past the source-frame limit, so every site is printed, compactly, at
 * its own line. */
export function renderDeferredWarnings(
  diags: readonly ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
): string {
  const sorted = [...diags].sort(
    (a, b) => a.loc.file.localeCompare(b.loc.file) || a.loc.start - b.loc.start,
  );
  const indexes = new Map<string, LineIndex>();
  const lines = sorted.map((d) => {
    const text = sourceTextByFile.get(d.loc.file);
    let at = "";
    if (text !== undefined) {
      let index = indexes.get(d.loc.file);
      if (index === undefined) {
        index = lineIndex(text);
        indexes.set(d.loc.file, index);
      }
      const { lineStarts } = index;
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid]! <= d.loc.start) lo = mid;
        else hi = mid - 1;
      }
      const inserted = d.inserted ?? [];
      at = `:${lo + 1}:${d.loc.start - lineStarts[lo]! - insertedIn(inserted, lineStarts[lo]!, d.loc.start) + 1}`;
    }
    // A TypeScript statement's warning wraps the refusal; print the refusal.
    const wrapped =
      /^this statement throws when it runs \((.*)\), where it would have completed under Node/s.exec(
        d.message,
      );
    return `  ${d.loc.file}${at}: ${wrapped ? wrapped[1]! : d.message}`;
  });
  const n = diags.length;
  return (
    (n === 1
      ? "This statement defers to run time: it throws where it runs, and a program that never reaches it runs as it does under Node.\n"
      : `These ${n} statements defer to run time: each throws where it runs, and a program that never reaches it runs as it does under Node.\n`) +
    lines.join("\n")
  );
}

export function renderWarnings(
  diags: readonly ScrDiagnostic[],
  sourceTextByFile: Map<string, string>,
  opts: RenderOptions = {},
): string {
  const n = diags.filter((d) => !isNodeIslandNoteCode(d.code)).length;
  // Notes always render; warnings past the limit are counted by code.
  const shown: ScrDiagnostic[] = [];
  const hidden = new Map<string, number>();
  let warnings = 0;
  for (const d of diags) {
    if (isNodeIslandNoteCode(d.code) || warnings++ < WARNINGS_RENDERED) shown.push(d);
    else hidden.set(d.code, (hidden.get(d.code) ?? 0) + 1);
  }
  const rendered = renderDiagnostics(shown, sourceTextByFile, opts);
  if (n === 0) return rendered;
  const rest = n - Math.min(n, WARNINGS_RENDERED);
  const more =
    rest === 0
      ? ""
      : `\n\n${rest} more warning${rest === 1 ? "" : "s"} not shown (${[...hidden]
          .map(([code, count]) => `${code} ×${count}`)
          .join(", ")}); 'scriptc coverage --print=diagnostics' lists every site.`;
  return (
    rendered +
    more +
    `\n\n${n} warning${n === 1 ? "" : "s"}: the program compiled, but ${n === 1 ? "this site" : "these sites"} can behave differently from Node.`
  );
}
