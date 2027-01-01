class Resource {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
    console.log("acquire " + name);
  }
  [Symbol.dispose](): void {
    console.log("dispose " + this.name);
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await null;
    console.log("async dispose " + this.name);
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.name + ": " + error.message;
  return "thrown " + String(error);
}

process.on("uncaughtException", (error: unknown) => {
  console.log("uncaught " + describe(error));
});

function hoisted(): string {
  return "hoisted " + first.name;
}

try {
  console.log(hoisted());
} catch (error) {
  console.log("early read -> " + describe(error));
}

using first = new Resource("first");
using second = new Resource("second");

const closure = (): string => "closure " + first.name;
class Holder {
  method(): string {
    return "method " + second.name;
  }
  static staticMethod(): string {
    return "static " + first.name + "/" + second.name;
  }
}
export function exported(): string {
  return "exported " + second.name;
}

function nested(): string {
  return (() => "nested " + first.name)();
}

console.log(hoisted());
console.log(closure());
console.log(new Holder().method());
console.log(Holder.staticMethod());
console.log(exported());
console.log(nested());

await using third = new Resource("third");

function afterAwait(): string {
  return "after await " + third.name + "/" + first.name;
}
console.log(afterAwait());
console.log("before dispose");

using exportedValue = new Resource("exported-value");
export { exportedValue };

function pair(): string {
  return "pair " + solo.name + "/" + missing.name;
}

function fail(): Resource {
  throw new Error("second acquisition failed");
}

try {
  console.log(pair());
} catch (error) {
  console.log("early read -> " + describe(error));
}

using solo = new Resource("solo"), missing = fail();
console.log("unreachable " + missing.name);
