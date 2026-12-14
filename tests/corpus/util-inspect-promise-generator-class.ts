import { inspect } from "node:util";
import { Buffer } from "node:buffer";

class Hooked {
  [inspect.custom](): string {
    return "hooked";
  }
}
class Exploding {
  [inspect.custom](): string {
    throw new Error("custom explode");
  }
}
class Silent {
  static label = "silent";
  static count = 3;
  value = 1;
}
class Quiet extends Silent {}
class Loud extends Silent {
  [inspect.custom](): string {
    return "loud";
  }
}

function* numbers() {
  yield 1;
}
async function* later() {
  yield 1;
}

const pending = new Promise<number>(() => {});
const fulfilled = Promise.resolve({ a: 1 });
const rejected = Promise.reject("bad");
rejected.catch(() => {});
console.log("promises", inspect(pending), inspect(fulfilled), inspect(rejected));

class Throwing extends Error {
  [inspect.custom](): string {
    throw new Error("custom failed");
  }
}
const throwingReason = new Promise<number>((_, reject) => reject(new Throwing()));
throwingReason.catch(() => 0);
for (let i = 0; i < 2; i++) {
  try {
    console.log("promise throwing", inspect(throwingReason));
  } catch (e) {
    console.log("promise throwing caught", (e as Error).message);
  }
}
console.log("promise nested", inspect({ pending, fulfilled }));
console.log("promise depth0", inspect([pending], { depth: 0 }));
console.log("promise compact", inspect([pending], { compact: true }));
console.log("promise repeated", inspect(pending), inspect(pending), inspect(pending));
let made = 0;
function makePending(): Promise<number> {
  made++;
  return new Promise<number>(() => {});
}
console.log("promise once", inspect(makePending()), made);
console.log("promise date", inspect(Promise.resolve(new Date(0))));
console.log("promise date arg", inspect(Promise.resolve(new Date(86400000)), { depth: 1 }));
const hookedSettled = Promise.resolve(new Hooked());
console.log("promise hook", inspect(hookedSettled));
console.log("promise hook off", inspect(hookedSettled, { customInspect: false }));
const explodingSettled = Promise.resolve(new Exploding());
for (let i = 0; i < 2; i++) {
  try {
    console.log("promise explode", inspect(explodingSettled));
  } catch (error) {
    console.log("promise explode caught", (error as Error).message);
  }
}

const gen = numbers();
const asyncGen = later();
console.log("generators", inspect(gen), inspect(asyncGen));
console.log("generator nested", inspect({ gen, asyncGen }));

const silent: unknown = Silent;
console.log("class", inspect(Silent));
console.log("class unknown", inspect(silent));
console.log("class depth0", inspect(Silent, { depth: 0 }));
console.log("subclass", inspect(Quiet));

console.log("hook typed", inspect(new Hooked()));
console.log("hook unknown", inspect(new Hooked() as unknown));
console.log("hook off", inspect(new Hooked(), { customInspect: false }));
console.log("hook subclass", inspect(new Quiet()));
console.log("hook subclass loud", inspect(new Loud()));
console.log("hook subclass unknown", inspect(new Loud() as unknown));

function labelled(a: number): number {
  return a;
}
const labelledProps = labelled as any;
labelledProps.x = 1;
labelledProps.yy = { z: 2 };
console.log("function compact", inspect(labelledProps, { compact: true }));
console.log("function default", inspect(labelledProps));

const cyclic: any = { p: new Promise<number>(() => {}) };
cyclic.self = cyclic;
console.log("promise in cycle", inspect(cyclic, { depth: null }));

const narrowObject = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };
const narrowSettled = Promise.resolve(narrowObject);
await new Promise<void>((resolve) => setTimeout(resolve, 0));
console.log("promise narrow", inspect(narrowSettled, { breakLength: 20 }));
const narrowBox: any = { p: narrowSettled };
narrowBox.self = narrowBox;
console.log("promise narrow nested", inspect(narrowBox, { depth: null, breakLength: 20 }));

const bytes = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
console.log("buffer", inspect(bytes));
console.log("buffer maxArrayLength", inspect(bytes, { maxArrayLength: 1 }));
console.log("buffer long", inspect(Buffer.alloc(60, 7)));
console.log("buffer nested", inspect({ bytes }));
class Holder {
  label = "b";
}
class Shout extends Holder {
  [inspect.custom](): string {
    return `shout ${this.label}`;
  }
}
function show(value: Holder): void {
  console.log(`hook base typed ${inspect(value)}`);
  console.log(`hook base typed off ${inspect(value, { customInspect: false })}`);
  console.dir(value);
}
show(new Shout());
console.log("hook holder typed", inspect(new Holder()));

class Named {
  static label = "hello";
}
console.log("class compact", inspect(Named, { compact: true }));
console.log("class compact narrow", inspect(Named, { compact: true, breakLength: 12 }));
console.log("class compact default", inspect(Named));

async function drain(): Promise<void> {
  gen.next();
  gen.next();
  await asyncGen.next();
  await asyncGen.next();
}
await drain();

class LocalBase {
  label = "base";
}
function localFirst(): LocalBase {
  class Sub extends LocalBase {
    [inspect.custom](): string {
      return `first ${this.label}`;
    }
  }
  return new Sub();
}
function localSecond(): LocalBase {
  class Sub extends LocalBase {
    [inspect.custom](): string {
      return `second ${this.label}`;
    }
  }
  return new Sub();
}
console.log("local hook first", inspect(localFirst()), inspect(localSecond()));
console.log("local hook first again", inspect(localFirst()));
console.log("local hook nested", inspect({ first: localFirst(), second: localSecond() }));
console.log("local hook unknown", inspect(localSecond() as unknown));
console.log("local hook promise", inspect(Promise.resolve(localFirst())));
function localInherited(): Holder {
  class Sub extends Shout {}
  return new Sub();
}
function localOverride(): Holder {
  class Sub extends Shout {
    [inspect.custom](): string {
      return `local override ${this.label}`;
    }
  }
  return new Sub();
}
console.log("local inherited hook", inspect(localInherited()));
console.log("local override hook", inspect(localOverride()));
class MetaBase {
  label = "meta";
  [inspect.custom](): string {
    return `meta base ${this.label}`;
  }
}
function metaFirst(): MetaBase {
  class Sub extends MetaBase {
    [inspect.custom](): string {
      return `meta first ${this.label}`;
    }
  }
  return new Sub();
}
function metaSecond(): MetaBase {
  class Sub extends MetaBase {
    [inspect.custom](): string {
      return `meta second ${this.label}`;
    }
  }
  return new Sub();
}
console.log("meta hook self", inspect(new MetaBase()));
console.log("meta hook subclasses", inspect(metaFirst()), inspect(metaSecond()));
console.log("meta hook subclasses nested", inspect({ first: metaFirst(), second: metaSecond() }));
console.log("meta hook subclass promise", inspect(Promise.resolve(metaFirst())));
class ChainBase {
  label = "chain";
  [inspect.custom](): string {
    return `chain base ${this.label}`;
  }
}
class ChainMiddle extends ChainBase {
  order = 2;
}
function chainLocal(): ChainBase {
  class Sub extends ChainMiddle {
    [inspect.custom](): string {
      return `chain local ${this.label}`;
    }
  }
  return new Sub();
}
function chainInherited(): ChainBase {
  class Sub extends ChainMiddle {}
  return new Sub();
}
console.log("chain hook self", inspect(new ChainBase()));
console.log("chain hook local", inspect(chainLocal()));
console.log("chain hook inherited", inspect(chainInherited()));
console.log("chain hook local nested", inspect({ local: chainLocal(), inherited: chainInherited() }));
console.log("chain hook local promise", inspect(Promise.resolve(chainLocal())));
