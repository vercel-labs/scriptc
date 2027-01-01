// `then`, `catch` and `finally` on a promise without a value: the result
// settles where a promise that the handler returns does, whatever form the
// handler has, and rejects with it.
const log: string[] = [];

const wait = (name: string, fail = false): Promise<void> =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      log.push(name);
      if (fail) reject(new Error(name));
      else resolve();
    }, 2),
  );

const job: any = { run: (name: string) => wait(name), value: () => 7 };
const good = (): Promise<void> => Promise.resolve();
const bad = (): Promise<void> => Promise.reject(new Error("first"));
const yes = log.length === 0;
const maybe = (on: boolean): Promise<void> | undefined => (on ? wait("maybe") : undefined);
const named = async (): Promise<void> => {
  await wait("named");
};

const cases: [string, () => Promise<unknown>][] = [
  ["catch, concise", () => bad().catch(() => wait("a"))],
  ["catch, conditional", () => bad().catch(() => (yes ? wait("a") : undefined))],
  ["catch, two promises", () => bad().catch(() => (yes ? wait("a") : wait("b")))],
  ["catch, block", () => bad().catch(() => { return wait("a"); })],
  ["catch, untyped", () => bad().catch(() => job.run("a"))],
  ["catch, async", () => bad().catch(async () => wait("a"))],
  ["catch, named", () => bad().catch(named)],
  ["catch, maybe", () => bad().catch(() => maybe(true))],
  ["catch, maybe not", () => bad().catch(() => maybe(false))],
  ["catch, error", () => bad().catch((error) => wait(error.message))],
  ["catch, void", () => bad().catch(() => void log.push("effect"))],
  ["then, concise", () => good().then(() => wait("a"))],
  ["then, conditional", () => good().then(() => (yes ? wait("a") : undefined))],
  ["then, untyped", () => good().then<void>(() => job.run("a"))],
  ["then, untyped conditional", () => good().then<void>(() => (yes ? job.run("a") : undefined))],
  ["then, untyped block", () => good().then<void>(() => { return job.run("a"); })],
  ["then, untyped value", () => good().then<void>(() => job.value())],
  ["then, named", () => good().then(named)],
  ["then, both handlers", () => bad().then(() => wait("no"), () => (yes ? wait("a") : wait("b")))],
  ["finally, concise", () => good().finally(() => wait("a"))],
  ["finally, conditional", () => good().finally(() => (yes ? wait("a") : undefined))],
];
for (const [name, start] of cases) {
  await start();
  console.log(`${name}: ${log.splice(0).join()}`);
}

const outcome = (promise: Promise<void>): Promise<string> =>
  promise.then(
    () => "fulfilled",
    (error: Error) => `rejected ${error.message}`,
  );
console.log(await outcome(bad().catch(() => Promise.reject(new Error("second")))));
console.log(await outcome(bad().catch(() => (yes ? wait("third", true) : undefined))));
console.log(await outcome(good().then<void>(() => job.run("no failure"))));

// A retry loop, which must not go on before the pause is over.
let tries = 0;
const connect = async (): Promise<void> => {
  tries++;
  if (tries < 3) throw new Error("refused");
};
const retry = async (): Promise<void> => {
  await connect().catch(() => wait("pause").then(retry));
};
log.splice(0);
await retry();
console.log(tries, log.splice(0).join());
