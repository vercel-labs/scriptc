// util.styleText over a custom stream: Node's internal/util/colors decides
// colorization from FORCE_COLOR alone when it is set, and otherwise from the
// stream's own isTTY and getColorDepth — the depth is compared with `> 2`
// after the JS coercions, and getColorDepth is read twice (typeof, then the
// call) with the stream as `this`.
import { styleText } from "node:util";

delete process.env.FORCE_COLOR;
delete process.env.NO_COLOR;
delete process.env.NODE_DISABLE_COLORS;

type StreamParts = Record<string, unknown>;
const stream = (extra: StreamParts): StreamParts => ({ write() {}, on() {}, ...extra });

function show(label: string, run: () => string): void {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error: any) {
    console.log(label, "threw", error?.name, error?.code ?? "", error?.message);
  }
}

function watch(parts: StreamParts, key: string, answer: () => unknown): () => number {
  let reads = 0;
  Object.defineProperty(parts, key, {
    get() {
      reads += 1;
      return answer();
    },
  });
  return () => reads;
}
function withReads(label: string, parts: StreamParts, reads: () => number): void {
  show(label, () => {
    const text = styleText("red", "x", { stream: parts });
    return `${reads()} ${text}`;
  });
}

for (const tty of [true, false, 1, 0, undefined]) show(`tty-${String(tty)}`, () => styleText("red", "x", { stream: stream({ isTTY: tty }) }));
for (const depth of [2, 3, "24", 24n] as const) show(`depth-${typeof depth}-${String(depth)}`, () =>
  styleText("red", "x", { stream: stream({ isTTY: true, getColorDepth: () => depth }) }));
show("depth-not-a-function", () => styleText("red", "x", { stream: stream({ isTTY: true, getColorDepth: "deep" }) }));

let calls = 0;
let parts = stream({ isTTY: true });
watch(parts, "getColorDepth", () => (++calls === 1 ? () => 24 : 0));
show("depth-second-read-not-a-function", () => styleText("red", "x", { stream: parts }));

parts = stream({ isTTY: true });
withReads("tty-reads", parts, watch(parts, "isTTY", () => true));
parts = stream({ isTTY: true });
parts["getColorDepth"] = function (this: StreamParts) {
  return this === parts ? 24 : 1;
};
show("depth-this", () => styleText("red", "x", { stream: parts }));

parts = stream({ isTTY: false });
withReads("depth-unread-when-not-tty", parts, watch(parts, "getColorDepth", () => () => 24));

parts = stream({});
watch(parts, "isTTY", () => {
  throw new RangeError("tty-boom");
});
show("tty-getter-throws", () => styleText("red", "x", { stream: parts }));
show("depth-throws", () => styleText("red", "x", { stream: stream({ isTTY: true, getColorDepth: () => { throw new TypeError("depth-boom"); } }) }));

show("not-a-stream", () => styleText("red", "x", { stream: { isTTY: true } }));
parts = { isTTY: true };
const journal: string[] = [];
const readableReads = watch(parts, "_readableState", () => {
  journal.push("_readableState");
  return {};
});
const writableReads = watch(parts, "_writableState", () => {
  journal.push("_writableState");
  return undefined;
});
watch(parts, "write", () => {
  journal.push("write");
  return undefined;
});
show("node-stream-state-order", () => {
  const text = styleText("red", "x", { stream: parts });
  return `${journal.join(",")} ${readableReads()}/${writableReads()} ${text}`;
});
show("pipe-and-on", () => styleText("red", "x", { stream: { pipe() {}, on() {}, isTTY: true } }));
show("web-readable", () => styleText("red", "x", { stream: { pipeThrough() {}, getReader() {}, cancel() {}, isTTY: true } }));
show("web-writable", () => styleText("red", "x", { stream: { getWriter() {}, abort() {}, isTTY: true } }));
show("transform-stream", () => styleText("red", "x", { stream: new TransformStream() }));
show("transform-readable", () => styleText("red", "x", { stream: new TransformStream().readable }));
show("transform-writable", () => styleText("red", "x", { stream: new TransformStream().writable }));
show("abort-never-read", () =>
  styleText("red", "x", {
    stream: {
      write() {},
      on() {},
      isTTY: true,
      get abort() {
        throw new Error("abort-read");
      },
    },
  }),
);
show("validate-false-ignores-stream", () => styleText("red", "x", { validateStream: false, stream: 5 }));

show("hex-colorized", () => styleText(["#ff0000", "bold"], "a\u001b[1mb", { stream: stream({ isTTY: true }) }));
show("hex-plain", () => styleText(["#ff0000", "bold"], "a\u001b[1mb", { stream: stream({ isTTY: false }) }));

process.env.FORCE_COLOR = "3";
show("force-color-tty-false", () => styleText("red", "x", { stream: stream({ isTTY: false }) }));
show("force-color-depth-ignored", () => styleText("red", "x", { stream: stream({ isTTY: true, getColorDepth: () => 1 }) }));
process.env.FORCE_COLOR = "0";
show("force-zero", () => styleText("red", "x", { stream: stream({ isTTY: true }) }));
delete process.env.FORCE_COLOR;
show("plain-again", () => styleText("red", "x", { stream: stream({ isTTY: false }) }));
