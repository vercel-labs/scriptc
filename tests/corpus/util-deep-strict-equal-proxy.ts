import { isDeepStrictEqual } from "node:util";

type Log = string[];
function make(log: Log, name: string, target: object, hidden = false): object {
  return new Proxy(target, {
    get(t, k, r) {
      log.push(`${name}.get:${String(k)}`);
      return hidden && k === "constructor" ? undefined : Reflect.get(t, k, r);
    },
    has(t, k) {
      log.push(`${name}.has:${String(k)}`);
      return Reflect.has(t, k);
    },
    ownKeys(t) {
      log.push(`${name}.ownKeys`);
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t, k) {
      log.push(`${name}.gopd:${String(k)}`);
      return Reflect.getOwnPropertyDescriptor(t, k);
    },
    getPrototypeOf(t) {
      log.push(`${name}.proto`);
      return Reflect.getPrototypeOf(t);
    },
  });
}
function pair(label: string, a: object, b: object, skip = false, hidden = false): void {
  const log: Log = [];
  console.log(label, isDeepStrictEqual(make(log, "a", a, hidden), make(log, "b", b, hidden), skip), log.join(","));
}
function mixed(label: string, proxyTarget: object, plain: unknown, skip = false, plainFirst = false): void {
  const log: Log = [];
  const p = make(log, "a", proxyTarget);
  console.log(label, isDeepStrictEqual(plainFirst ? plain : p, plainFirst ? p : plain, skip), log.join(","));
}
function nullProto(): object {
  const o: any = Object.create(null);
  o.x = 1;
  return o;
}
function inherited(): object {
  const o: any = Object.create({ z: 2 });
  o.x = 1;
  return o;
}
pair("obj-eq", { x: 1, y: "s" }, { x: 1, y: "s" });
pair("obj-value", { x: 1, y: 2 }, { x: 1, y: 3 });
pair("obj-keys", { x: 1 }, { y: 1 });
pair("obj-order", { x: 1, y: 2 }, { y: 2, x: 1 });
mixed("obj-plain", { x: 1 }, { x: 1 });
mixed("plain-obj", { x: 1 }, { x: 1 }, false, true);
pair("obj-nested", { v: { x: [1, 2] } }, { v: { x: [1, 2] } });
pair("obj-skip", { x: 1 }, { x: 1 }, true);
pair("obj-nullproto", nullProto(), nullProto());
pair("arr-eq", [1, 2, 3], [1, 2, 3]);
pair("arr-value", [1, 2], [1, 3]);
pair("arr-length", [1, 2], [1, 2, 3]);
mixed("arr-plain", [1, 2], [1, 2]);
pair("arr-hole", [1, , 3], [1, , 3]);
mixed("obj-arrproxy-skip", [], {}, true, true);
pair("proxy-hidden-proto", { x: 1 }, inherited(), false, true);
{
  const log: Log = [];
  const p = make(log, "a", { x: 1 });
  console.log("proxy-number", isDeepStrictEqual(p, 5), log.join(","));
}
