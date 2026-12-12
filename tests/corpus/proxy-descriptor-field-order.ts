// Descriptor normalization follows ToPropertyDescriptor's field order
// (enumerable, configurable, value, writable, get, set) and stops at the
// first getter that throws: later fields never run.
const log: string[] = [];
type Getter = () => unknown;
function descriptor(fields: Record<string, Getter>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(fields)) {
    Object.defineProperty(out, name, { get: fields[name], configurable: true });
  }
  return out;
}
function field(name: string, value: unknown): Getter {
  return () => {
    log.push(name);
    return value;
  };
}
function run(label: string, make: () => Record<string, unknown>): void {
  log.length = 0;
  const target: Record<string, unknown> = {};
  const handler = {
    getOwnPropertyDescriptor(_t: any, _k: any): any {
      return make();
    },
  };
  const proxy = new Proxy(target, handler);
  try {
    const d = Object.getOwnPropertyDescriptor(proxy, "x") as Record<string, unknown>;
    console.log(label, "ok", log.join(","), String(d.value));
  } catch (error) {
    console.log(label, "error", log.join(","), (error as Error).message);
  }
}
run("all", () =>
  descriptor({
    enumerable: field("enumerable", true),
    configurable: field("configurable", true),
    value: field("value", 1),
    writable: field("writable", true),
    get: field("get", undefined),
    set: field("set", undefined),
  }),
);
run("throw-configurable", () =>
  descriptor({
    enumerable: field("enumerable", true),
    configurable: () => {
      log.push("configurable");
      throw new Error("stop here");
    },
    value: field("value", 1),
    writable: field("writable", true),
    get: field("get", undefined),
    set: field("set", undefined),
  }),
);
