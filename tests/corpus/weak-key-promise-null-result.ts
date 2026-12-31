// A weak collection keys a promise by identity and leaves its result alone.
// The result here is a nullable class instance: null must stay null, however
// the promise settles, before or after it became a key.
class Row {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  label(): string {
    return `row ${this.name}`;
  }
}

const asked = new WeakMap<Promise<Row | null>, string>();

const find = async (name: string): Promise<Row | null> => (name === "" ? null : new Row(name));
const findLater = async (name: string): Promise<Row | null> => {
  await null;
  return name === "" ? null : new Row(name);
};
const forward = async (name: string): Promise<Row | null> => findLater(name);

async function show(title: string, promise: Promise<Row | null>): Promise<void> {
  asked.set(promise, title);
  const row = await promise;
  console.log(asked.get(promise), row === null ? "no row" : row.label());
}

for (const name of ["a", ""]) {
  await show("find", find(name));
  await show("later", findLater(name));
  await show("forward", forward(name));
  await show("race", Promise.race([findLater(name), findLater(name)]));
  const settled = find(name);
  await settled;
  await show("settled", settled);
  await show("settled again", settled);
}

const jobs = new WeakSet<Promise<void>>();
const job = (async (): Promise<void> => {
  await null;
})();
jobs.add(job);
await job;
console.log(jobs.has(job), jobs.add(job).has(job));
