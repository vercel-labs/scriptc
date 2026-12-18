// A checked-dynamic value whose members are accessors: every public read of
// a property must run the getter with the value as receiver, once per read,
// exactly as Node does. Covers own and inherited getters, Object.defineProperty,
// class instance and static getters, accessors on arrays and functions,
// setter-only properties, a throwing getter, and read order and counts.
const own = { get x() { return "own-getter"; } };
const ov: unknown = own;
console.log("elem", (ov as any).x);
console.log("json", JSON.stringify(ov));
console.log("in", "x" in (ov as any));
console.log("keys", Object.keys(ov as any).join(","));
console.log("values", Object.values(ov as any).join(","));
console.log("entries", JSON.stringify(Object.entries(ov as any)));
const { x: ownX } = ov as any;
console.log("destructure", ownX);
console.log("spread", JSON.stringify({ ...(ov as any) }));

const proto = { get inherited() { return 42; } };
const child: any = Object.create(proto);
child.data = 1;
const cv: unknown = child;
console.log("inherited elem", (cv as any).inherited, (cv as any).data);
console.log("inherited in", "inherited" in (cv as any), "data" in (cv as any));
console.log("inherited keys", Object.keys(cv as any).join(","));
console.log("inherited values", Object.values(cv as any).join(","));
console.log("inherited json", JSON.stringify(cv));

const dp: any = {};
Object.defineProperty(dp, "shown", { get() { return "dp"; }, enumerable: true, configurable: true });
Object.defineProperty(dp, "hidden", { get() { return "no"; }, enumerable: false, configurable: true });
const dv: unknown = dp;
console.log("defineProperty", (dv as any).shown, (dv as any).hidden);
console.log("defineProperty json", JSON.stringify(dv), "keys", Object.keys(dv as any).join(","));
console.log("defineProperty values", Object.values(dv as any).join(","));

class Point {
  data = 1;
  get doubled() { return this.data * 2; }
  static get kind() { return "point"; }
}
const pv: unknown = new Point();
console.log("class", (pv as any).doubled, (pv as any).data);
console.log("class json", JSON.stringify(pv), "keys", Object.keys(pv as any).join(","));
console.log("class values", JSON.stringify(Object.values(pv as any)));
console.log("class spread", JSON.stringify({ ...(pv as any) }));

const arr: any[] = [1, 2];
Object.defineProperty(arr, "total", { get() { return arr[0] + arr[1]; }, enumerable: true, configurable: true });
const av: unknown = arr;
console.log("array", (av as any).total, (av as any)[0], (av as any).length);
console.log("array json", JSON.stringify(av), "keys", Object.keys(av as any).join(","));
console.log("array values", JSON.stringify(Object.values(av as any)));
console.log("array spread", JSON.stringify({ ...(av as any) }));

const fn: any = function named() {};
Object.defineProperty(fn, "tag", { get() { return "F"; }, enumerable: true, configurable: true });
const fv: unknown = fn;
console.log("function", (fv as any).tag, "keys", Object.keys(fv as any).join(","));
console.log("function spread", JSON.stringify({ ...(fv as any) }));

const setOnly: any = {};
Object.defineProperty(setOnly, "sink", { set(_v: number) {}, enumerable: true, configurable: true });
const sv: unknown = setOnly;
console.log("setter-only", (sv as any).sink, JSON.stringify(sv), JSON.stringify(Object.values(sv as any)));

let trace: string[] = [];
const ordered = {
  get a() { trace.push("a"); return 1; },
  b: 2,
  get c() { trace.push("c"); return 3; },
};
const odv: unknown = ordered;
trace = [];
console.log("order values", JSON.stringify(Object.values(odv as any)), trace.join(","));
trace = [];
console.log("order entries", JSON.stringify(Object.entries(odv as any)), trace.join(","));
trace = [];
console.log("order json", JSON.stringify(odv), trace.join(","));
trace = [];
console.log("order spread", JSON.stringify({ ...(odv as any) }), trace.join(","));
trace = [];
console.log("order elem", (odv as any).c, (odv as any).a, trace.join(","));

const throwing = { get boom(): number { throw new Error("kaboom"); }, ok: 1 };
const tv: unknown = throwing;
try { console.log((tv as any).boom); } catch (e) { console.log("throw elem", (e as Error).message); }
try { console.log(JSON.stringify(tv)); } catch (e) { console.log("throw json", (e as Error).message); }
try { console.log(Object.values(tv as any)); } catch (e) { console.log("throw values", (e as Error).message); }
try { console.log(JSON.stringify({ ...(tv as any) })); } catch (e) { console.log("throw spread", (e as Error).message); }
try { const { boom: b } = tv as any; console.log("throw destructure", b); } catch (e) { console.log("throw destructure", (e as Error).message); }
