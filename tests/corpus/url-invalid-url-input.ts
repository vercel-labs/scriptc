process.noDeprecation = true;

const attempt = (label: string, fn: () => unknown): void => {
  try {
    console.log(`${label} ok ${String(fn())}`);
  } catch (error) {
    const refused: any = error;
    const given = refused.input === undefined ? "undefined" : JSON.stringify(refused.input);
    const base = refused.base === undefined ? "undefined" : JSON.stringify(refused.base);
    console.log(`${label} ${refused.name} ${refused.message} ${refused.code} input=${given} base=${base} keys=${Object.keys(refused).join(",")}`);
  }
};

attempt("schemeless", () => new URL("nope"));
attempt("empty", () => new URL(""));
attempt("spaces", () => new URL("  nope  "));
attempt("number", () => new URL(123 as any));
attempt("null", () => new URL(null as any));
attempt("stringable", () => new URL({ toString: () => "http://x y" } as any));
attempt("lone surrogate", () => new URL("\ud800nope"));
attempt("percent host", () => new URL("http://%zz/"));
attempt("big port", () => new URL("http://a:99999999/"));
attempt("bad base", () => new URL("/x", "nope"));
attempt("bad input with base", () => new URL("http://a b", "http://x/"));
attempt("empty base", () => new URL("/x", ""));
attempt("bad base object", () => new URL("/x", new URL("http://a b") as any));

const refused: any = (() => {
  try {
    new URL("http://a b", "http://x/");
  } catch (error) {
    return error;
  }
})();
console.log(`instanceof TypeError ${refused instanceof TypeError}`);
const descriptor: PropertyDescriptor = Object.getOwnPropertyDescriptor(refused, "input")!;
console.log(`descriptor ${descriptor.writable} ${descriptor.enumerable} ${descriptor.configurable} ${descriptor.value === "http://a b"}`);
console.log(`keys ${Object.keys(refused).join(",")} base ${refused.base}`);
console.log(`in ${"input" in refused} ${"base" in refused} ${refused.hasOwnProperty("input")}`);
delete refused.input;
delete refused.base;
console.log(`deleted ${"input" in refused} ${"base" in refused} ${refused.input} ${refused.base} ${Object.keys(refused).join(",")}`);
refused.input = "again";
refused.base = 7;
console.log(`again ${"input" in refused} ${"base" in refused} ${refused.input} ${refused.base} ${Object.keys(refused).join(",")}`);
