// An out-of-range port in an http2 authority is refused the way Node's URL
// parser refuses it: the runtime parses the authority itself, so both the
// cleartext and the TLS authority throw a catchable error and the process
// keeps running. The numeric-port dial's own validation is pinned by
// tests/corpus/out-of-range-port-dials.ts.
import * as http2 from "node:http2";

const attempt = (label: string, dial: () => unknown): void => {
  try {
    dial();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, (error as NodeJS.ErrnoException).code);
  }
};

attempt("h2", () => http2.connect("http://127.0.0.1:70000"));
attempt("h2s", () => http2.connect("https://127.0.0.1:70000"));
setTimeout(() => console.log("survived"), 5);
