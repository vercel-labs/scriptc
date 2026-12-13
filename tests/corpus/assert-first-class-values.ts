import assert from "node:assert";

const at: any = assert.throws;
const am: any = assert.match;
const ar: any = assert.rejects;

function shown(error: unknown): string {
  const e = error as { name: string; code?: string; message: string; generatedMessage?: boolean; operator?: string };
  return [e.name, e.code, JSON.stringify(e.message), "gen=" + e.generatedMessage, "op=" + e.operator].join(" ");
}

function attempt(label: string, run: () => unknown): void {
  try {
    console.log(label, "passed", typeof run());
  } catch (error) {
    console.log(label, shown(error));
  }
}

async function awaited(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    console.log(label, "resolved", typeof (await run()));
  } catch (error) {
    console.log(label, shown(error));
  }
}

function namedFalse(): boolean {
  return false;
}

console.log(typeof at, typeof am, typeof ar, at === assert.throws, am === assert.match, ar === assert.rejects);
console.log(at.name, am.name, ar.name);

attempt("bare", () => at(() => { throw new Error("x"); }));
attempt("bare-return", () => at(() => {}));
attempt("regex", () => at(() => { throw new Error("boom"); }, /bo+m/));
attempt("regex-miss", () => at(() => { throw new Error("boom"); }, /nope/));
attempt("regex-miss-message", () => at(() => { throw new Error("boom"); }, /nope/, "custom"));
attempt("shape", () => at(() => { throw new TypeError("bad"); }, { name: "TypeError", message: /ba/ }));
attempt("shape-miss", () => at(() => { throw new TypeError("bad"); }, { name: "RangeError" }));
attempt("array-matcher", () => at(() => { throw { 0: 1 }; }, [1]));
attempt("array-matcher-empty", () => at(() => { throw { 0: 1 }; }, []));
attempt("array-matcher-miss", () => at(() => { throw { 0: 2 }; }, [1]));
attempt("primitive-array-matcher", () => at(() => { throw 7; }, [1]));
attempt("error-instance", () => at(() => { throw new Error("boom"); }, new Error("boom")));
attempt("message-form", () => at(() => { throw new Error("custom"); }, "custom"));
attempt("message-ambiguous", () => at(() => { throw new Error("custom"); }, "custom", "second"));
attempt("number-expected", () => at(() => { throw new Error("x"); }, 5));
attempt("not-a-callback", () => at(5));
attempt("missing-name", () => at(() => {}, { name: "TypeError" }));
attempt("primitive-throw", () => at(() => { throw "oops"; }, { message: "oops" }));
attempt("undefined-expected", () => at(() => { throw new Error("x"); }, undefined));
attempt("predicate-miss", () => at(() => { throw new TypeError("bad"); }, () => false));
attempt("named-predicate-false", () => at(() => { throw new Error("x"); }, namedFalse));
attempt("proxy-predicate", () => at(() => {}, new Proxy(function predicate() {}, {})));

const throwingMessage = { toString(): string { throw new Error("toString ran"); } };
const emptyStringMessage = { toString: () => "" };
attempt("predicate-miss-error-message", () => at(() => { throw new Error("x"); }, () => false, new Error("mine")));
attempt("shape-passing-error-message", () => at(() => { throw new Error("ok"); }, { message: "ok" }, new Error("unused")));
attempt("nested-throws-message", () => at(() => { throw new Error("x"); }, () => {
  try { at(() => { throw new Error("y"); }); } catch {}
  return false;
}, { toString: () => "outer message" }));
attempt("literal-sentinel-message", () => at(() => null, undefined, "\u0001scriptc:assert-message-value is literal text"));
attempt("regex-error-message", () => at(() => { throw new Error("x"); }, /nope/, new TypeError("mine")));
attempt("shape-error-message", () => at(() => { throw new TypeError("bad"); }, { name: "RangeError" }, new TypeError("mine")));
attempt("primitive-object-matcher-error", () => at(() => { throw 7; }, { message: "x" }, new TypeError("mine")));
attempt("missing-error-message", () => at(() => {}, undefined, new Error("m")));
attempt("number-message", () => at(() => { throw new Error("x"); }, /nope/, 5));
attempt("symbol-message", () => at(() => { throw new Error("x"); }, /nope/, Symbol("s")));
attempt("empty-message", () => at(() => { throw new Error("x"); }, /nope/, ""));
attempt("falsy-shape-message", () => at(() => { throw new TypeError("bad"); }, { name: "RangeError" }, 0));
attempt("passing-message", () => at(() => { throw new Error("x"); }, undefined, throwingMessage));
attempt("passing-predicate-message", () => at(() => { throw new Error("x"); }, (error: unknown) => error instanceof Error, throwingMessage));
attempt("missing-throwing-message", () => at(() => {}, { name: "TypeError" }, throwingMessage));
attempt("regex-empty-string-message", () => at(() => { throw new Error("x"); }, /nope/, emptyStringMessage));
attempt("missing-empty-string-message", () => at(() => {}, { name: "TypeError" }, emptyStringMessage));

function kept(label: string, run: () => void, matcher: unknown): void {
  try {
    run();
    console.log(label, "passed");
  } catch (error) {
    const e = error as { name: string; expected?: unknown };
    console.log(label, e.name, "same=" + (e.expected === matcher));
  }
}

const laterRe = /later/;
kept("missing-expected-regex", () => at(() => {}, laterRe), laterRe);
attempt("symbol-regex", () => at(() => { throw Symbol("s"); }, /s/));
attempt("symbol-regex-miss", () => at(() => { throw Symbol("s"); }, /z/));

const proxyMatcher = new Proxy({ message: "x" }, {});
attempt("proxy-shape", () => at(() => { throw new Error("x"); }, proxyMatcher));

attempt("match", () => am("abc", /b/));
attempt("match-miss", () => am("abc", /z/));
attempt("match-miss-message", () => am("abc", /z/, "custom"));
attempt("match-error-message", () => am("abc", /z/, new TypeError("mine")));
attempt("match-non-string", () => am(7, /z/));
attempt("match-non-string-throwing", () => am(7, /z/, throwingMessage));
attempt("match-non-regex", () => am("abc", "z"));
attempt("match-empty-string-message", () => am("abc", /z/, emptyStringMessage));

await awaited("rejects-bare", () => ar(async () => { throw new Error("x"); }));
await awaited("rejects-regex-miss", () => ar(async () => { throw new Error("boom"); }, /nope/));
await awaited("rejects-fulfilled", () => ar(async () => 1));
await awaited("rejects-fulfilled-error-message", () => ar(async () => 1, undefined, new Error("m")));
await awaited("rejects-promise", () => ar(Promise.reject(new Error("given"))));
await awaited("rejects-shape-miss", () => ar(async () => { throw new TypeError("bad"); }, { name: "RangeError" }));
await awaited("rejects-string-expected", () => ar(async () => { throw new Error("custom"); }, "custom"));
await awaited("rejects-not-promise", () => ar(() => 5));
await awaited("rejects-not-callback", () => ar(5));
const stalled = ar({ then() {}, catch() {} }, { message: "kept only by the reaction" });
void stalled;
const proxyThen = {
  then: new Proxy(
    (_res: unknown, rej: (error: unknown) => void) => rej(new TypeError("proxy-then")),
    {
      apply(target, thisArg, argArray) {
        console.log("proxy-then-this", thisArg === proxyThen);
        return Reflect.apply(target, thisArg, argArray);
      },
    },
  ),
  catch() {},
};
await awaited("rejects-proxy-then", () => ar(proxyThen, { name: "TypeError", message: "proxy-then" }));
const proxyCallback = new Proxy(async () => { throw new Error("later"); }, {});
await awaited("rejects-proxy-callback", () => ar(proxyCallback));
const ticks: string[] = [];
const hop = ar(Promise.reject(new Error("hop")), () => {
  ticks.push("matcher");
  return true;
});
hop.then(() => ticks.push("settled"), () => ticks.push("settled"));
for (let index = 1; index <= 4; index++) Promise.resolve().then(() => ticks.push("tick" + index));
for (let index = 0; index < 8; index++) await Promise.resolve();
console.log("rejects-order", ticks.join(","));
const sync = await Promise.resolve()
  .then(() => ar(() => { throw new Error("sync"); }))
  .then(() => "passed", (error: unknown) => "rejected " + shown(error));
console.log("rejects-sync-throw", sync);
const nested = await ar(async () => {
  try {
    await ar(async () => { throw new Error("inner"); }, /miss/);
  } catch (error) {
    console.log("rejects-nested", shown(error));
    throw new Error("rethrown");
  }
}).then(() => "passed", (error: unknown) => "outer " + shown(error));
console.log("rejects-nested-done", nested);
