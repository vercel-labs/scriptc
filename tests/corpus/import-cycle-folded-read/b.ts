import { TAG } from "./a.ts";
export const early = (() => {
  try {
    return typeof TAG;
  } catch (e: any) {
    return `${e.name}: ${e.message}`;
  }
})();
export const earlyKey = (() => {
  try {
    const o = { [TAG]: 1 };
    return `ok ${o[TAG]}`;
  } catch (e: any) {
    return `${e.name}: ${e.message}`;
  }
})();
export const classKey = (() => {
  try {
    class C {
      [TAG] = 1;
    }
    return `ok ${(new C() as any)[TAG]}`;
  } catch (e: any) {
    return `${e.name}: ${e.message}`;
  }
})();
export function probe() {
  return TAG;
}
