// Array.fromAsync accepts a source that mixes values and promises: each
// element is awaited through the async-from-sync rules, so the result holds
// the settled values and every element costs the same two microtask hops.
// Node.js prints the same.

const log: string[] = [];

async function ticker(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    log.push("t" + i);
    await null;
  }
}

function report(label: string, job: Promise<number[]>): Promise<void> {
  return job.then(
    (values) => {
      log.push(label + " " + values.map((v) => String(v)).join(""));
    },
    (e) => {
      log.push(label + " caught " + (e as Error).message);
    },
  );
}

function reportUnits(label: string, job: Promise<(number | undefined)[]>): Promise<void> {
  return job.then(
    (values) => {
      log.push(label + " " + values.map((v) => String(v)).join(""));
    },
    (e) => {
      log.push(label + " caught " + (e as Error).message);
    },
  );
}

async function* promises(): AsyncGenerator<number> {
  yield Promise.resolve(5);
  yield Promise.resolve(6);
}

async function main(): Promise<void> {
  console.log((await Array.fromAsync([1, Promise.resolve(2), 3])).join(","));
  console.log((await Array.fromAsync([Promise.resolve(1), 2])).join(","));
  const mixedTypes: (number | string | Promise<string> | undefined)[] = [
    1,
    Promise.resolve("a"),
    undefined,
  ];
  console.log((await Array.fromAsync(mixedTypes)).map((v) => String(v)).join(","));

  const holey: (number | Promise<number> | undefined)[] = [1, , Promise.resolve(3)];
  const filled = await Array.fromAsync(holey);
  console.log(filled.length, filled.map((v) => String(v)).join(","));

  console.log((await Array.fromAsync(new Set<number | Promise<number>>([1, Promise.resolve(2)]))).join(","));
  console.log((await Array.fromAsync(new Set([Promise.resolve(4), 5]))).join(","));
  const heterogeneous = await Array.fromAsync<number | string>(
    new Set<number | Promise<string>>([1, Promise.resolve("x")]),
  );
  console.log(heterogeneous.join(","));

  const overlapping: (number | Promise<number | string>)[] = [
    1,
    Promise.resolve(2),
    Promise.resolve("x"),
  ];
  console.log((await Array.fromAsync(overlapping)).map((v) => String(v)).join(","));

  const units: (Promise<number> | undefined)[] = [Promise.resolve(2), undefined, Promise.resolve(1)];
  console.log((await Array.fromAsync(units)).map((v) => String(v)).join(","));
  const unitSet = new Set<Promise<number> | undefined>([Promise.resolve(2), undefined]);
  console.log((await Array.fromAsync(unitSet)).map((v) => String(v)).join(","));
  const unitMapped = await Array.fromAsync([1, 2], (v: number): Promise<number> | undefined =>
    v === 1 ? undefined : Promise.resolve(v),
  );
  console.log(unitMapped.map((v) => String(v)).join(","));

  const mapped = await Array.fromAsync([1, 2, 3], (v: number) =>
    v % 2 === 1 ? Promise.resolve(v * 10) : v,
  );
  console.log(mapped.join(","));

  const values: (string | Promise<string>)[] = ["a", Promise.resolve("b")];
  const upper = await Array.fromAsync(values, (v: string) => v.toUpperCase());
  console.log(upper.join(","));

  console.log((await Array.fromAsync(promises())).map((v) => String(v)).join(","));

  try {
    await Array.fromAsync([1, Promise.reject(new Error("first")), 3]);
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  try {
    await Array.fromAsync([Promise.resolve(1), Promise.reject(new Error("second"))]);
  } catch (e) {
    console.log("caught", (e as Error).message);
  }

  try {
    await Array.fromAsync([1, Promise.resolve(2), 3], (v: number) =>
      v === 2 ? Promise.reject(new Error("mapped")) : v,
    );
  } catch (e) {
    console.log("caught", (e as Error).message);
    return;
  } finally {
    const tick = ticker(40);
    const jobs = [
      report("values", Array.fromAsync([1, 2])),
      report("mixed", Array.fromAsync([1, Promise.resolve(2)])),
      report("promise first", Array.fromAsync([Promise.resolve(1), 2])),
      report("set mixed", Array.fromAsync(new Set<number | Promise<number>>([1, Promise.resolve(2)]))),
      report("map mixed", Array.fromAsync([1, 2], (v: number) => (v === 1 ? v : Promise.resolve(v)))),
      report("rejected", Array.fromAsync([1, Promise.reject(new Error("timing")), 3])),
      reportUnits(
        "units",
        Array.fromAsync([Promise.resolve(1), undefined] as (Promise<number> | undefined)[]),
      ),
      reportUnits(
        "map units",
        Array.fromAsync([1], (v: number): number | Promise<number> | undefined => undefined),
      ),
    ];
    log.push("sync end");
    await Promise.all(jobs);
    await tick;
    console.log(log.join("\n"));
  }
}

main();
