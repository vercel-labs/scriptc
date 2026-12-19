// A spread argument pack on a generic interface call must be expanded across
// fixed parameters (and any trailing rest parameter), never passed whole into
// the first fixed parameter.
interface Ops {
  pair<T>(a: T, b: T): string;
  mix<T>(first: number, second: string, ...rest: T[]): string;
  withDefault<T>(a: T, b?: number): string;
}

class Impl implements Ops {
  pair<T>(a: T, b: T): string {
    return `${String(a)}:${String(b)}`;
  }
  mix<T>(first: number, second: string, ...rest: T[]): string {
    return `${first}|${second}|${rest.length}|${rest.join(",")}`;
  }
  withDefault<T>(a: T, b = 99): string {
    return `${String(a)}:${b}`;
  }
}

class SubImpl extends Impl {
  override pair<T>(a: T, b: T): string {
    return `sub:${String(a)}:${String(b)}`;
  }
}

function runPair(o: Ops, xs: [number, number]): string {
  return o.pair(...xs);
}
function runMix(o: Ops, head: [number, string], tail: number[]): string {
  return o.mix(...head, ...tail);
}
function runDefault(o: Ops, short: [string]): string {
  return o.withDefault(...short);
}

const impl: Ops = new Impl();
const sub: Ops = new SubImpl();
console.log(runPair(impl, [10, 20]));
console.log(runPair(sub, [30, 40]));
console.log(runMix(impl, [7, "hi"], [1, 2, 3]));
console.log(runDefault(impl, ["only"]));
