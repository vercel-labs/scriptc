// util.styleText over a custom stream: Node's internal/util/colors decides
// colorization from FORCE_COLOR alone when it is set, and otherwise from the
// stream's own isTTY and getColorDepth — the depth is compared with `> 2`
// after the JS coercions, and getColorDepth is read twice (typeof, then the
// call) with the stream as `this`.
import { styleText } from "node:util";

const style = styleText;
delete process.env.FORCE_COLOR;
delete process.env.NO_COLOR;
delete process.env.NODE_DISABLE_COLORS;

interface StreamParts {
  [key: string]: unknown;
}

const stream = (extra: StreamParts): StreamParts => ({ write() {}, on() {}, ...extra });

function show(label: string, run: () => string): void {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error: any) {
    console.log(label, "threw", error?.name, error?.code ?? "", error?.message);
  }
}

show("tty-true", () => style("red", "x", { stream: stream({ isTTY: true }) }));
show("tty-false", () => style("red", "x", { stream: stream({ isTTY: false }) }));
show("tty-missing", () => style("red", "x", { stream: stream({}) }));
show("tty-one", () => style("red", "x", { stream: stream({ isTTY: 1 }) }));
show("tty-empty-string", () => style("red", "x", { stream: stream({ isTTY: "" }) }));
show("tty-object", () => style("red", "x", { stream: stream({ isTTY: {} }) }));
show("tty-zero", () => style("red", "x", { stream: stream({ isTTY: 0 }) }));

for (const depth of [1, 2, 3, 24, "24", "1", null, undefined, true, false, 24n, {}]) {
  show(`depth-${String(depth)}`, () =>
    style("red", "x", {
      stream: stream({
        isTTY: true,
        getColorDepth: () => depth,
      }),
    }),
  );
}

show("depth-not-a-function", () => style("red", "x", { stream: stream({ isTTY: true, getColorDepth: "deep" }) }));
show("depth-null-member", () => style("red", "x", { stream: stream({ isTTY: true, getColorDepth: null }) }));
show("tty-false-with-depth", () =>
  style("red", "x", { stream: stream({ isTTY: false, getColorDepth: () => 24 }) }),
);
show("depth-this", () => {
  const parts: StreamParts = { write() {}, on() {}, isTTY: true };
  parts["getColorDepth"] = function (this: StreamParts) {
    return this === parts ? 24 : 1;
  };
  return style("red", "x", { stream: parts });
});
show("tty-reads", () => {
  let reads = 0;
  const parts: StreamParts = { write() {}, on() {} };
  Object.defineProperty(parts, "isTTY", {
    get() {
      reads += 1;
      return true;
    },
  });
  const styled = style("red", "x", { stream: parts });
  return `${reads} ${JSON.stringify(styled)}`;
});
show("depth-reads", () => {
  let reads = 0;
  const parts: StreamParts = { write() {}, on() {}, isTTY: true };
  Object.defineProperty(parts, "getColorDepth", {
    get() {
      reads += 1;
      return () => 24;
    },
  });
  const styled = style("red", "x", { stream: parts });
  return `${reads} ${JSON.stringify(styled)}`;
});
show("depth-unread-when-not-tty", () => {
  let reads = 0;
  const parts: StreamParts = { write() {}, on() {}, isTTY: false };
  Object.defineProperty(parts, "getColorDepth", {
    get() {
      reads += 1;
      return () => 24;
    },
  });
  style("red", "x", { stream: parts });
  return String(reads);
});
show("tty-getter-throws", () => {
  const parts: StreamParts = { write() {}, on() {} };
  Object.defineProperty(parts, "isTTY", {
    get() {
      throw new RangeError("tty-boom");
    },
  });
  return style("red", "x", { stream: parts });
});
show("depth-throws", () =>
  style("red", "x", {
    stream: stream({
      isTTY: true,
      getColorDepth: () => {
        throw new TypeError("depth-boom");
      },
    }),
  }),
);

show("hex-colorized", () =>
  style(["#ff0000", "#00ff00"], "a\u001b[39mb", { stream: stream({ isTTY: true }) }),
);
show("hex-plain", () => style(["#ff0000", "bold"], "a\u001b[1mb", { stream: stream({ isTTY: false }) }));
show("formats-plain", () => style(["bold", "red"], "a\u001b[39mb", { stream: stream({ isTTY: false }) }));
show("invalid-format-plain", () => style(["nope"], "x", { stream: stream({ isTTY: false }) }));
show("invalid-stream-handle", () => style("red", "x", { stream: new URL("https://example.com") }));
show("depth-second-read-not-a-function", () => {
  let reads = 0;
  const parts: StreamParts = { write() {}, on() {}, isTTY: true };
  Object.defineProperty(parts, "getColorDepth", {
    get() {
      reads += 1;
      return reads === 1 ? () => 24 : 0;
    },
  });
  return style("red", "x", { stream: parts });
});
show("readable-state-before-writable", () => {
  const order: string[] = [];
  const parts: StreamParts = { isTTY: true };
  Object.defineProperty(parts, "_readableState", {
    get() {
      order.push("_readableState");
      return {};
    },
  });
  Object.defineProperty(parts, "_writableState", {
    get() {
      order.push("_writableState");
      return undefined;
    },
  });
  Object.defineProperty(parts, "write", {
    get() {
      order.push("write");
      return undefined;
    },
  });
  const styled = style("red", "x", { stream: parts });
  return `${order.join(",")} ${JSON.stringify(styled)}`;
});
show("abort-never-read", () => {
  const order: string[] = [];
  const parts: StreamParts = {
    write() {},
    on() {},
    isTTY: true,
    get abort() {
      order.push("abort");
      throw new Error("abort-read");
    },
    get pipeThrough() {
      order.push("pipeThrough");
      return undefined;
    },
  } as StreamParts;
  const styled = style("red", "x", { stream: parts });
  return `${order.join(",")} ${JSON.stringify(styled)}`;
});
show("validate-false-ignores-stream", () => style("red", "x", { validateStream: false, stream: 5 }));
show("null-stream", () => style("red", "x", { stream: null }));
show("undefined-stream", () => style("red", "x", { stream: undefined }));

show("not-a-stream", () => style("red", "x", { stream: { isTTY: true } }));
show("on-only", () => style("red", "x", { stream: { on() {}, isTTY: true } }));
show("write-and-on", () => style("red", "x", { stream: { write() {}, on() {}, isTTY: true } }));
show("pipe-and-on", () => style("red", "x", { stream: { pipe() {}, on() {}, isTTY: true } }));
show("readable-state", () => style("red", "x", { stream: { _readableState: {}, isTTY: true } }));
show("writable-state", () => style("red", "x", { stream: { _writableState: {}, isTTY: true } }));
show("web-readable", () =>
  style("red", "x", { stream: { pipeThrough() {}, getReader() {}, cancel() {}, isTTY: true } }),
);
show("web-readable-partial", () =>
  style("red", "x", { stream: { pipeThrough() {}, getReader() {}, isTTY: true } }),
);
show("web-writable", () => style("red", "x", { stream: { getWriter() {}, abort() {}, isTTY: true } }));
show("inherited-stream-members", () =>
  style("red", "x", { stream: Object.create({ write() {}, on() {}, isTTY: true }) }),
);

process.env.FORCE_COLOR = "3";
show("force-color-tty-false", () => style("red", "x", { stream: stream({ isTTY: false }) }));
show("force-color-depth-ignored", () =>
  style("red", "x", { stream: stream({ isTTY: true, getColorDepth: () => 1 }) }),
);
process.env.FORCE_COLOR = "0";
show("force-zero", () => style("red", "x", { stream: stream({ isTTY: true }) }));
process.env.FORCE_COLOR = "2";
show("force-two", () => style("red", "x", { stream: stream({ isTTY: false }) }));
delete process.env.FORCE_COLOR;
show("plain-again", () => style("red", "x", { stream: stream({ isTTY: false }) }));

show("transform-stream", () => style("red", "x", { stream: new TransformStream() }));
show("transform-readable", () => style("red", "x", { stream: new TransformStream().readable }));
show("transform-writable", () => style("red", "x", { stream: new TransformStream().writable }));
show("encoder-stream", () => style("red", "x", { stream: new TextEncoderStream() }));
show("decoder-stream", () => style("red", "x", { stream: new TextDecoderStream() }));
show("compression-stream", () => style("red", "x", { stream: new CompressionStream("gzip") }));
show("decompression-stream", () => style("red", "x", { stream: new DecompressionStream("gzip") }));
show("readable-stream", () => style("red", "x", { stream: new ReadableStream() }));
show("writable-stream", () => style("red", "x", { stream: new WritableStream() }));
