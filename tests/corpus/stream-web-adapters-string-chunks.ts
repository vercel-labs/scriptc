// Readable.toWeb of a string stream yields string chunks, Writable.toWeb
// writes a string chunk, and Writable.fromWeb wraps a WritableStream<string>.
import { Readable, Writable } from "node:stream";

const log: string[] = [];

async function main(): Promise<void> {
  const encoded = Readable.from(["hello", " ", "world"], { encoding: "utf8" });
  for await (const chunk of Readable.toWeb(encoded)) {
    log.push(`readable ${typeof chunk} ${chunk.toUpperCase()}`);
  }

  const writable = new Writable({
    write(chunk: Buffer, _encoding: string, callback: (error?: Error | null) => void): void {
      log.push(`writable ${Buffer.isBuffer(chunk)} ${chunk.toString()}`);
      callback();
    },
  });
  const writer = Writable.toWeb(writable).getWriter();
  await writer.write("hello");
  await writer.write("world");
  await writer.close();
  log.push(`writable finished ${writable.writableFinished}`);

  const seen: string[] = [];
  const web = new WritableStream<string>({
    write(chunk: string): void {
      seen.push(chunk);
    },
  });
  const wrapped = Writable.fromWeb(web, { objectMode: true });
  wrapped.write("alpha");
  wrapped.end("beta");
  await new Promise<void>((resolve) => wrapped.on("close", () => resolve()));
  log.push(`fromWeb ${seen.join(" ")}`);

  for (const line of log) console.log(line);
}

void main();
