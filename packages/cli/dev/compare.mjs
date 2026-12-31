// Comparing a program run under Node.js with the same program built by
// scriptc. The stdout normalization, diff and sentence come from
// @scriptc/experimental's dual-run engine (dual-run-core.js), vendored here
// because that module is not a published entry point and scriptc does not
// depend on the package. Unlike that engine, this comparison also looks at
// stderr when either run exits nonzero: the uncaught error's class and
// message must match, even though Node and the compiled runtime format the
// rest of the report differently.

/** Node's spec reporter embeds real durations and stack frames; the runner's
 * property block and cause fold are internal output the compiled runtime
 * omits. Everything else is compared byte for byte. */
export function normalizeNodeTestOutput(stdout) {
  const out = [];
  let inPropBlock = false;
  for (const line of stdout.split("\n")) {
    if (inPropBlock) {
      if (/^\s*\}\s*$/.test(line)) inPropBlock = false;
      continue;
    }
    if (/^\s+\.\.\. \d+ lines? matching cause stack trace \.\.\.$/.test(line)) continue;
    if (/^\s+at /.test(line)) {
      if (line.trimEnd().endsWith("{")) inPropBlock = true;
      continue;
    }
    out.push(
      line
        .replace(/\(\d+(?:\.\d+)?ms\)/g, "(Xms)")
        .replace(/^ℹ duration_ms .*$/, "ℹ duration_ms X"),
    );
  }
  return out.join("\n");
}

/** The class and message of an uncaught error in a report, or null when the
 * text has none. Native reports "Uncaught TypeError: message"; Node reports
 * "TypeError: message" after its source frame. */
export function uncaughtHeadline(stderr) {
  const match =
    /^(?:Uncaught[ \t]+)?([A-Za-z_$][\w$]*(?:Error|Exception)|Error|Exception)(?:[ \t]*\[[^\]]+\])?:[ \t]*(.*)$/m.exec(
      stderr,
    );
  return match === null ? null : `${match[1]}: ${match[2]}`.trimEnd();
}

/** How two runs differ, or null when they agree. stdout passes through the
 * node:test normalization unless `normalize` is false (a program's own output
 * is compared as written). stderr is compared whole when both runs exit 0;
 * otherwise only the uncaught error headline is compared, and a missing
 * headline on either side is not a difference. */
export function compareLanes(node, native, { normalize = true } = {}) {
  const normalizeOutput = normalize ? normalizeNodeTestOutput : (text) => text;
  const differences = [];
  if (node.exitCode !== native.exitCode)
    differences.push({
      stream: "exit code",
      node: `${node.exitCode}`,
      native: `${native.exitCode}`,
    });
  const nodeOut = normalizeOutput(node.stdout);
  const nativeOut = normalizeOutput(native.stdout);
  if (nodeOut !== nativeOut)
    differences.push({ stream: "stdout", node: nodeOut, native: nativeOut });
  if (node.exitCode === 0 && native.exitCode === 0) {
    const nodeErr = normalizeOutput(node.stderr);
    const nativeErr = normalizeOutput(native.stderr);
    if (nodeErr !== nativeErr)
      differences.push({ stream: "stderr", node: nodeErr, native: nativeErr });
  } else {
    const nodeHeadline = uncaughtHeadline(node.stderr);
    const nativeHeadline = uncaughtHeadline(native.stderr);
    if (nodeHeadline !== null && nativeHeadline !== null && nodeHeadline !== nativeHeadline)
      differences.push({ stream: "stderr", node: nodeHeadline, native: nativeHeadline });
  }
  return differences.length === 0 ? null : differences;
}

function firstDifference(a, b) {
  const left = a.split("\n");
  const right = b.split("\n");
  for (let i = 0; i < Math.max(left.length, right.length); i++) if (left[i] !== right[i]) return i;
  return -1;
}

function testNameAt(text, lineIndex) {
  const lines = text.split("\n");
  const result = /^\s*(?:✔|✖|▶|⚠)\s+(.*?)(?:\s+\((?:X|\d*\.?\d+)ms\))?(?:\s+#.*)?\s*$/;
  for (let i = Math.min(lineIndex, lines.length - 1); i >= 0; i--) {
    const match = result.exec(lines[i]);
    if (match && match[1] !== "") return match[1];
  }
  return null;
}

const DIFF_CONTEXT = 3;
const DIFF_MAX_LINES = 40;

function formatDiff(stream, node, native) {
  const line = firstDifference(node, native);
  if (line < 0) return "";
  const left = node.split("\n");
  const right = native.split("\n");
  const start = Math.max(0, line - DIFF_CONTEXT);
  const end = Math.min(Math.max(left.length, right.length), line + DIFF_CONTEXT + 1);
  const out = [`@@ ${stream} line ${line + 1}`];
  for (let i = start; i < end; i++) {
    if (left[i] === right[i]) {
      out.push(`   ${left[i] ?? ""}`);
      continue;
    }
    out.push(` - ${left[i] ?? ""}`);
    out.push(` + ${right[i] ?? ""}`);
  }
  if (end < Math.max(left.length, right.length))
    out.push(`   … ${Math.max(left.length, right.length) - end} more lines`);
  if (out.length > DIFF_MAX_LINES) out.length = DIFF_MAX_LINES;
  return out.join("\n");
}

/** One readable sentence and diff for the first difference. */
export function describeDifferences(name, differences) {
  const first = differences[0];
  if (first.stream === "exit code")
    return `${name}: native exit code ${first.native}, node ${first.node}`;
  const where = firstDifference(first.node, first.native) + 1;
  const test = testNameAt(first.node, where - 1);
  const heading = `${name}${test === null ? "" : ` ${JSON.stringify(test)}`}: native ${first.stream} differs at line ${where}`;
  return `${heading}\n${formatDiff(first.stream, first.node, first.native)}`;
}
