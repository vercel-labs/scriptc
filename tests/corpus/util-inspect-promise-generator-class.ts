import { inspect } from "node:util";
import { Buffer } from "node:buffer";

class Hooked {
  [inspect.custom](): string {
    return "hooked";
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
