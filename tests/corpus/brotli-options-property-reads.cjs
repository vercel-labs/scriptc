// Node reads zlib's Brotli options through ordinary property access:
// `opts.params` and `opts.dictionary` run a getter with the option object as
// `this`, answer a member inherited from the prototype, and propagate a
// getter's throw. lib/zlib.js's Brotli() reads `opts.params` once for its
// `if (opts?.params)` check, once as Object.keys' argument and once per
// `opts.params[key]`, so a getter observes each of those reads; Object.keys
// decides which keys are visited, so an own non-enumerable key is skipped and
// a Proxy's ownKeys trap runs; a string `params` value contributes its first
// UTF-16 code unit to the type check.
const zlib = require("node:zlib");

function show(label, run) {
  try {
    const result = run();
    console.log(label, "ok", result.length);
  } catch (error) {
    console.log(label, error.name, error.code, JSON.stringify(error.message));
  }
}

const text = Buffer.from("brotli options ".repeat(8));

// A getter, an inherited member and a thrown getter all reach the option read.
show("params getter", () =>
  zlib.brotliCompressSync(text, {
    get params() {
      return { 0: "x" };
    },
  }),
);
show("params inherited", () => zlib.brotliCompressSync(text, Object.create({ params: { 0: "x" } })));
show("params getter throws", () =>
  zlib.brotliCompressSync(text, {
    get params() {
      throw new Error("params getter threw");
    },
  }),
);

// Each of Brotli()'s reads of opts.params is observable: the second one is
// Object.keys' argument, the third one is the per-key `opts.params[key]`.
show("params getter reread throws", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      if (reads > 1) throw new Error("params reread threw");
      return { 0: 1 };
    },
  });
});
show("params getter value read throws", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      if (reads > 2) throw new Error("params value read threw");
      return { 0: 1 };
    },
  });
});
show("params getter keys come from the Object.keys read", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      return reads === 1 ? { 0: 1 } : {};
    },
  });
});
// The type error names a fresh `opts.params[key]`, so the member is read a
// second time for the message.
show("params member reread for the type error", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    params: {
      get 0() {
        reads++;
        return reads === 1 ? "x" : 0;
      },
    },
  });
});

// `opts.params[key]` is not an optional read: a nullish `opts.params` at
// the value read, or at the type error's fresh read, throws the property
// read's TypeError.
show("params value read null", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      return reads > 2 ? null : { 0: 1 };
    },
  });
});
show("params type error read undefined", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      return reads > 3 ? undefined : { 0: "x" };
    },
  });
});
// The value read indexes with Object.keys' key itself: "00" names parameter
// 0, but a string answers no element at "00".
show("params string at a non-canonical key", () => {
  let reads = 0;
  return zlib.brotliCompressSync(text, {
    get params() {
      reads++;
      return reads > 2 ? "é" : { "00": 1 };
    },
  });
});

// Object.keys visits own enumerable string keys only.
show("params non-enumerable", () =>
  zlib.brotliCompressSync(text, {
    params: Object.defineProperty({}, "0", { value: "x", enumerable: false }),
  }),
);
show("params non-enumerable number", () =>
  zlib.brotliCompressSync(text, {
    params: Object.defineProperty({}, "0", { value: 1, enumerable: false }),
  }),
);
show("params enumerable", () => zlib.brotliCompressSync(text, { params: { 0: 1 } }));

// Object.keys runs a Proxy's ownKeys trap, and `opts.params[key]` runs its
// get trap.
show("params proxy ownKeys throws", () =>
  zlib.brotliCompressSync(text, {
    params: new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys trap threw");
        },
      },
    ),
  }),
);
const proxyTarget = { 0: 1 };
show("params proxy get", () =>
  zlib.brotliCompressSync(text, {
    params: new Proxy(proxyTarget, {
      get() {
        return 1;
      },
    }),
  }),
);
show("params proxy get throws", () =>
  zlib.brotliCompressSync(text, {
    params: new Proxy(proxyTarget, {
      get() {
        throw new Error("get trap threw");
      },
    }),
  }),
);
show("params proxy get non-number", () =>
  zlib.brotliCompressSync(text, {
    params: new Proxy(
      {},
      {
        ownKeys() {
          return ["0"];
        },
        getOwnPropertyDescriptor() {
          return { value: 1, enumerable: true, configurable: true, writable: true };
        },
        get() {
          return "x";
        },
      },
    ),
  }),
);

// A typed array's Object.keys names its indices, whose values are elements: a
// Uint8Array(10) reaches the out-of-range parameter 9.
show("params typed array", () => zlib.brotliCompressSync(text, { params: new Uint8Array(10) }));
show("params typed array short", () =>
  zlib.brotliCompressSync(text, { params: new Uint8Array([1, 2]) }),
);

// A string params value is indexed by Object.keys, whose first value is the
// first UTF-16 code unit, not its first UTF-8 byte.
show("params string ascii", () => zlib.brotliCompressSync(text, { params: "x" }));
show("params string e-acute", () => zlib.brotliCompressSync(text, { params: "é" }));
show("params string emoji", () => zlib.brotliCompressSync(text, { params: "😀" }));

// The dictionary read follows the same property rules.
show("dictionary getter", () =>
  zlib.brotliCompressSync(text, {
    get dictionary() {
      return Buffer.from("dictionary");
    },
  }),
);
show("dictionary inherited", () =>
  zlib.brotliCompressSync(text, Object.create({ dictionary: Buffer.from("dictionary") })),
);
show("dictionary getter throws", () =>
  zlib.brotliCompressSync(text, {
    get dictionary() {
      throw new Error("dictionary getter threw");
    },
  }),
);
