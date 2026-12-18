// `T | Promise<T>` with T a FUNCTION type: a codec answers its result either
// directly or in a promise, and the result is a cleanup callback. Awaiting
// the union answers the callback itself — `await` never calls it.

interface Codec<T> {
  deserialize(): T | Promise<T>;
}

class Key<T> {
  readonly codec?: Codec<T>;
  constructor(codec?: Codec<T>) {
    this.codec = codec;
  }
}

function pick(async: boolean): (() => string) | Promise<() => string> {
  if (async) return Promise.resolve(() => "async");
  return () => "sync";
}

async function main(): Promise<void> {
  const direct = new Key<() => string>({
    deserialize() {
      return () => "ok";
    },
  });
  const read = await direct.codec!.deserialize();
  console.log(read());

  const promised = new Key<() => string>({
    deserialize() {
      return Promise.resolve(() => "later");
    },
  });
  const readLater = await promised.codec!.deserialize();
  console.log(readLater());

  // A callback whose own return type is a promise is the value as well.
  const cleanup = new Key<() => Promise<void>>({
    deserialize() {
      return async () => {
        console.log("cleanup");
      };
    },
  });
  const runCleanup = await cleanup.codec!.deserialize();
  await runCleanup();

  // The callback arm is a value, not a thunk: awaiting it counts no calls.
  let calls = 0;
  const counted = () => {
    calls++;
    return "counted";
  };
  const held: (() => string) | Promise<() => string> = counted;
  const viaUnion = await held;
  console.log(viaUnion(), calls);

  console.log((await pick(false))(), (await pick(true))());

  const absent = new Key<() => Promise<void>>();
  console.log(absent.codec === undefined);
}

main();
