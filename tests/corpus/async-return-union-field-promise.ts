// An async function returns a field two union arms declare differently. The
// promise arm is adopted — a rejection rejects the function and a delayed
// fulfilment keeps its turn — and the text arm fulfils as itself. Both
// consumers, an async `return` and `await`, go through the joined union;
// Node's async resolution is the oracle for every line.
interface PromiseArm {
  kind: "promise";
  value: Promise<string>;
}
interface TextArm {
  kind: "text";
  value: string;
}

async function read(u: PromiseArm | TextArm): Promise<string> {
  return u.value;
}

async function readAwaited(u: PromiseArm | TextArm): Promise<string> {
  try {
    return "awaited:" + (await u.value);
  } catch (error) {
    return "awaited!:" + (error as Error).message;
  }
}

function resolvesLater(text: string): Promise<string> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(text), 5);
  });
}

function rejectsLater(message: string): Promise<string> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(message)), 10);
  });
}

const log: string[] = [];

async function main(): Promise<void> {
  log.push("start");
  const promised = read({ kind: "promise", value: resolvesLater("kept") });
  const plain = read({ kind: "text", value: "direct" });
  const rejected = read({ kind: "promise", value: rejectsLater("lost") });
  log.push("called");
  await promised.then((value) => log.push("promise:" + value));
  await plain.then((value) => log.push("text:" + value));
  await rejected.then(
    (value) => log.push("rejected:" + value),
    (error: Error) => log.push("rejected!:" + error.message),
  );
  log.push(await readAwaited({ kind: "promise", value: resolvesLater("kept") }));
  log.push(await readAwaited({ kind: "text", value: "direct" }));
  log.push(await readAwaited({ kind: "promise", value: rejectsLater("lost") }));
  log.push("done");
  console.log(log.join("\n"));
}

void main();
