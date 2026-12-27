async function callerOrder(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const value of new Set([1, 2])) seen.push(`set-${value}`);
    seen.push("set-end");
  })();
  seen.push("sync");
  await loop;
  console.log(seen.join(","));
}

async function reactions(): Promise<void> {
  const seen: string[] = [];
  Promise.resolve()
    .then(() => seen.push("t1"))
    .then(() => seen.push("t2"))
    .then(() => seen.push("t3"))
    .then(() => seen.push("t4"));
  for await (const [key, value] of new Map([["a", 1], ["b", 2]])) seen.push(`${key}${value}`);
  seen.push("map-end");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  console.log(seen.join(","));

  const chars: string[] = [];
  Promise.resolve()
    .then(() => chars.push("t1"))
    .then(() => chars.push("t2"))
    .then(() => chars.push("t3"));
  for await (const char of "a\u{1F600}b") chars.push(char);
  chars.push("string-end");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  console.log(chars.join(","));

  const views: string[] = [];
  Promise.resolve().then(() => views.push("t1"));
  for await (const value of new Map([["k", 7]]).values()) views.push(`v${value}`);
  for await (const key of new Set(["s"]).keys()) views.push(`k${key}`);
  views.push("views-end");
  await Promise.resolve();
  await Promise.resolve();
  console.log(views.join(","));
}

async function earlyExits(): Promise<void> {
  const broken: string[] = [];
  for await (const value of new Set([1, 2, 3])) {
    broken.push(`b${value}`);
    Promise.resolve().then(() => broken.push(`t${value}`));
    if (value === 2) break;
  }
  broken.push("after");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  console.log(broken.join(","));

  const returns: string[] = [];
  async function stop(): Promise<void> {
    for await (const char of "xy") {
      returns.push(`r${char}`);
      Promise.resolve().then(() => returns.push(`t${char}`));
      return;
    }
  }
  await stop();
  returns.push("after");
  await Promise.resolve();
  await Promise.resolve();
  console.log(returns.join(","));

  const thrown: string[] = [];
  try {
    for await (const [key] of new Map([["m", 1]])) {
      thrown.push(`x${key}`);
      Promise.resolve().then(() => thrown.push("t"));
      throw new Error("stop");
    }
  } catch {
    thrown.push("caught");
  }
  await Promise.resolve();
  await Promise.resolve();
  console.log(thrown.join(","));
}

async function emptyAndShrinking(): Promise<void> {
  const empty: string[] = [];
  Promise.resolve().then(() => empty.push("t1"));
  for await (const value of new Set<number>()) empty.push(`v${value}`);
  empty.push("end");
  await Promise.resolve();
  await Promise.resolve();
  console.log(empty.join(","));

  const shrinking = new Set([1, 2, 3]);
  const visited: number[] = [];
  Promise.resolve().then(() => shrinking.delete(3));
  for await (const value of shrinking) visited.push(value);
  console.log(visited.join(","), shrinking.size);
}

async function bindings(): Promise<void> {
  const seen: string[] = [];
  let target = "seed";
  const write = (async (): Promise<void> => {
    Promise.resolve().then(() => seen.push(`read-${target}`));
    for await (target of new Set(["x", "y"])) seen.push(`loop-${target}`);
  })();
  await write;
  console.log(seen.join(","), target);

  const pairs: string[] = [];
  for await (const [key, value] of new Map([["a", 1]])) pairs.push(`${key}=${value}`);
  for await (const pair of new Map([["b", 2]])) pairs.push(`${pair[0]}=${pair[1]}`);
  var shared = "";
  for await (shared of new Set(["v"])) pairs.push(shared);
  console.log(pairs.join(","), shared);

  const kept: string[] = [];
  for await (const [first = "", second = 0] of new Map([["d", 4]])) kept.push(`${first}${second}`);
  console.log(kept.join(","));
}

async function main(): Promise<void> {
  await callerOrder();
  await reactions();
  await earlyExits();
  await emptyAndShrinking();
  await bindings();
}

void main();
