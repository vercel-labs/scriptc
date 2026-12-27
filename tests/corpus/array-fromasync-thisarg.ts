// Array.fromAsync calls its mapping function with the call's thisArg as
// `this`: the same object for every element, a primitive as itself, and
// undefined when the call names none. Node.js prints the same.

interface Counter {
  hits: number;
}

class Runner {
  tag = "R";
  plain(): Promise<string[]> {
    return Array.fromAsync([1], function (this: unknown) {
      return this === undefined ? "unbound" : "bound";
    });
  }
}

async function* numbers(): AsyncGenerator<number> {
  yield 1;
  yield 2;
}

async function main(): Promise<void> {
  const counter: Counter = { hits: 0 };
  const doubled = await Array.fromAsync(
    [1, 2, 3],
    function (this: Counter, v: number) {
      this.hits += v;
      return v * 2;
    },
    counter,
  );
  console.log(doubled.join(","), counter.hits);

  const other: Counter = { hits: 100 };
  const tagged = await Array.fromAsync(
    [1, 2],
    function (this: Counter, v: number, i: number) {
      return (this === counter ? "c" : "o") + v + i;
    },
    other,
  );
  console.log(tagged.join(","), other.hits);

  const asyncMapped = await Array.fromAsync(
    [1, 2],
    async function (this: Counter, v: number) {
      return this.hits + v * 100;
    },
    counter,
  );
  console.log(asyncMapped.join(","));

  const setMapped = await Array.fromAsync(
    new Set(["a", "b"]),
    function (this: Counter, s: string) {
      this.hits++;
      return s.toUpperCase();
    },
    counter,
  );
  console.log(setMapped.join(","), counter.hits);

  const generated = await Array.fromAsync(
    numbers(),
    function (this: Counter, v: number) {
      this.hits += 10;
      return v;
    },
    counter,
  );
  console.log(generated.join(","), counter.hits);

  const seen: unknown[] = [];
  function capture(this: unknown) {
    seen.push(this);
    return 0;
  }
  await Array.fromAsync([1], capture, undefined);
  await Array.fromAsync([1], capture, null);
  await Array.fromAsync([1], capture, 7);
  await Array.fromAsync([1], capture, "s");
  await Array.fromAsync([1], capture, true);
  console.log(seen.map((v) => typeof v + ":" + String(v)).join("|"));

  console.log((await new Runner().plain()).join(","));

  let lexical = "none";
  const box = { tag: "K" };
  await Array.fromAsync(
    [1],
    function (this: unknown) {
      lexical = (() => (this === box ? "captured" : "leaked"))();
      return 0;
    },
    box,
  );
  console.log(lexical);

  const order: string[] = [];
  const evaluated = await Array.fromAsync(
    [1],
    function (this: unknown) {
      order.push("call");
      return 1;
    },
    (order.push("thisArg"), { tag: "e" }),
  );
  console.log(evaluated.join(","), order.join(","));

  try {
    await Array.fromAsync(
      [1],
      function (this: Counter) {
        this.hits = -1;
        if (this.hits < 0) throw new Error("mapping failed");
        return 0;
      },
      counter,
    );
  } catch (e) {
    console.log("caught", (e as Error).message, counter.hits);
  }
}

main();
