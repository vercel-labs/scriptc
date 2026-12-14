// performance.mark and PerformanceObserver.observe validate their options bag
// before reading it: null is not an options object for observe, and an array
// is never one, whether the program holds it as a typed string[] or as an
// untyped value. A Proxy answers the shape of its target, so a proxied
// function is named as a function, with its `name` read through the Proxy (a
// trap's answer, or a trap's throw), and a proxied plain object is accepted.
// The no-options forms (observe(), mark(name, null)) keep Node's defaults.
import { performance, PerformanceObserver } from "node:perf_hooks";

const show = (label: string, fn: () => unknown): void => {
  try {
    fn();
    console.log(label, "ok");
  } catch (error) {
    const e = error as { name: string; code: string; message: string };
    console.log(label, e.name, e.code, e.message);
  }
};

const observer = new PerformanceObserver(() => {});
show("observe null", () => observer.observe(null as any));
const entryTypes: string[] = [];
show("observe string[] array", () => observer.observe(entryTypes as any));
const untyped: any = ["mark"];
show("observe untyped array", () => observer.observe(untyped));
show("observe no options", () => observer.observe(undefined as any));
show("mark null", () => performance.mark("with-null-options", null as any));
const options: string[] = [];
show("mark string[] array", () => performance.mark("with-array-options", options as any));
show("mark untyped array", () => performance.mark("with-untyped-array-options", untyped));

function named() {}
const callable: any = named;
show("observe proxy function", () => observer.observe(new Proxy(callable, {}) as any));
show("mark proxy function", () => performance.mark("with-proxy-function", new Proxy(callable, {}) as any));

const masked: any = new Proxy(callable, {
  get(_target: any, key: string): any {
    return key === "name" ? "masked" : undefined;
  },
});
show("observe proxy name trap", () => observer.observe(masked));
show("mark proxy name trap", () => performance.mark("with-proxy-name-trap", masked));

const throwing: any = new Proxy(callable, {
  get(_target: any, key: string): any {
    if (key === "name") throw new Error("name trap");
    return undefined;
  },
});
show("observe proxy throwing name trap", () => observer.observe(throwing));
show("mark proxy throwing name trap", () => performance.mark("with-proxy-throwing-name-trap", throwing));

show("observe proxy object", () => observer.observe(new Proxy({}, {}) as any));
show("mark proxy object", () => performance.mark("with-proxy-object", new Proxy({}, {}) as any).startTime >= 0);
