const pattern = new URLPattern();
const url = "https://example.com/path";
const base = "https://example.com/";

function report(label, run) {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
}

report("construct-number", () => new URLPattern(123).pathname);
report("construct-boolean", () => new URLPattern(false).pathname);
report("construct-invalid-both", () => new URLPattern(123, 456).pathname);
report("test-number", () => pattern.test(123));
report("exec-bigint", () => pattern.exec(1n));
report("exec-symbol", () => pattern.exec(Symbol("input")));
report("exec-invalid-both", () => pattern.exec(123, 456));
report("test-number-base", () => pattern.test(url, 123));
report("exec-object-base", () => pattern.exec(url, {}));
report("exec-record-number-base", () => pattern.exec({ pathname: "/path" }, 123));
report("exec-record-string-base", () => pattern.exec({ pathname: "/path" }, base));
report("exec-record-getter-before-base", () =>
  pattern.exec({
    get pathname() {
      throw new TypeError("input getter first");
    },
  }, 123),
);
report("test-null-base", () => pattern.test(url, null));
report("exec-null-base", () => pattern.exec(url, null));
report("test-record-null-base", () => pattern.test({}, null));

report("construct-null", () => new URLPattern(null).pathname);
report("test-omitted", () => pattern.test());
report("test-null", () => pattern.test(null));
report("exec-omitted", () => pattern.exec().inputs);
report("exec-undefined", () => pattern.exec(undefined).inputs);
report("exec-null", () => pattern.exec(null).inputs);
report("exec-explicit-undefined-base", () => pattern.exec(url, undefined).inputs);
report("exec-string-base", () => pattern.exec("/path", base).inputs);
report("exec-record", () => pattern.exec({ pathname: "/path" }).inputs);

const constructOrder = [];
report("construct-number-base", () => new URLPattern(url, 2).pathname);
report("construct-number-base-options", () => new URLPattern(url, 2, {}).pathname);
report("construct-object-base-options", () => new URLPattern(url, {}, {}).pathname);
report("construct-number-options", () => new URLPattern(url, base, 5).pathname);
report("construct-string-base-options", () => new URLPattern("/path", url, {}).pathname);
report("construct-record-number-base-options", () =>
  new URLPattern({ pathname: "/path" }, 2, {}).pathname,
);
report("construct-getter-before-number-base", () =>
  new URLPattern(
    {
      get pathname() {
        throw new TypeError("input getter first");
      },
    },
    2,
  ).pathname,
);
report("construct-getter-before-number-base-options", () =>
  new URLPattern(
    {
      get pathname() {
        throw new TypeError("input getter first");
      },
    },
    2,
    {},
  ).pathname,
);
report("construct-getter-before-options", () =>
  new URLPattern(
    {
      get pathname() {
        throw new TypeError("input getter first");
      },
    },
    {
      get ignoreCase() {
        throw new RangeError("options getter");
      },
    },
  ).pathname,
);
report("construct-getter-order", () => {
  const ordered = new URLPattern(
    {
      get pathname() {
        constructOrder.push("input.pathname");
        return "/path";
      },
    },
    {
      get ignoreCase() {
        constructOrder.push("options.ignoreCase");
        return true;
      },
    },
  );
  return constructOrder.join(" ") + " " + ordered.pathname;
});
