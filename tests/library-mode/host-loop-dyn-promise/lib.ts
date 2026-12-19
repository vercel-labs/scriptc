// A promise crossing the checked-dynamic tree: then/catch/finally on a dyn
// receiver must work in a host-loop library, not trap as unavailable.
const log: string[] = [];

function id(value: unknown): unknown {
  return value;
}

async function seven(): Promise<number> {
  return 7;
}

export async function run(): Promise<void> {
  const boxed = id(seven()) as Promise<number>;
  await new Promise<void>((resolve, reject) => {
    boxed
      .then((value) => {
        log.push(`then:${value}`);
      })
      .catch(reject)
      .finally(() => {
        resolve();
      });
  });
  try {
    await (id(Promise.reject(new Error("boom"))) as Promise<never>);
  } catch (error) {
    log.push(`caught:${String(error)}`);
  }
  const recovered = await (id(Promise.reject("bad")) as Promise<unknown>).catch(
    (reason) => `recovered:${String(reason)}`,
  );
  log.push(String(recovered));
}

export function drain(): void {
  for (const line of log) console.log(line);
  log.length = 0;
}
