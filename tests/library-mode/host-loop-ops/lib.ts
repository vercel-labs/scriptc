// Host operations: the embedder settles, rejects, or cancels tasks through
// the profile-declared symbols; orchestration stays ordinary async code.
import { hostOperation } from "@scriptc/experimental";

const log: string[] = [];

export async function run(): Promise<void> {
  log.push("start");
  const first = hostOperation("clipboard.read", new Uint8Array([1, 2]));
  const second = hostOperation("http.request");
  const [a, b] = await Promise.all([first, second]);
  log.push(`a:${a[0]},${a.length}`);
  log.push(`b:${b.length}`);
  try {
    await hostOperation("clipboard.read");
  } catch (error) {
    log.push(`rejected:${String(error)}`);
  }
  try {
    await hostOperation("clipboard.read");
  } catch (error) {
    log.push(`cancelled:${String(error).includes("AbortError")}`);
  }
}

export function startOrder(): void {
  void hostOperation("clipboard.read").then((value) => {
    log.push(`a:${value[0]}`);
  });
  void hostOperation("http.request").then((value) => {
    log.push(`b:${value[0]}`);
  });
}

export function startOne(): void {
  void hostOperation("clipboard.read");
}

export function drain(): void {
  for (const line of log) console.log(line);
  log.length = 0;
}
