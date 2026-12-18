// A readable destroyed without an end or an error while a for-await iterator
// is open (or before it starts): Node's iterator rejects with the eos
// premature close, and a stream that ended before the destroy still completes
// normally. destroy(error) delivers its own error. Chunks print as a count,
// so a read boundary never shows.
import { Readable } from "node:stream";

const before = new Readable({ read() {} });
before.destroy();
try {
  for await (const chunk of before) console.log(`before chunk ${chunk.length > 0}`);
  console.log("before end");
} catch (error) {
  const err = error as Error & { code?: string };
  console.log(`before error ${JSON.stringify(err.message)} ${err.code}`);
}

const during = new Readable({ read() {} });
during.push("one");
during.push("two");
let received = 0;
try {
  for await (const chunk of during) {
    received += chunk.length > 0 ? 1 : 0;
    during.destroy();
  }
  console.log("during end");
} catch (error) {
  const err = error as Error & { code?: string };
  console.log(`during error ${JSON.stringify(err.message)} ${err.code} chunks ${received}`);
}
console.log(`during destroyed ${during.destroyed} readableEnded ${during.readableEnded}`);

const withError = new Readable({ read() {} });
withError.destroy(new Error("boom"));
try {
  for await (const chunk of withError) console.log(`withError chunk ${chunk.length > 0}`);
  console.log("withError end");
} catch (error) {
  console.log(`withError error ${JSON.stringify((error as Error).message)}`);
}

const normal = Readable.from(["z"]);
try {
  for await (const chunk of normal) console.log(`normal chunk ${chunk.length > 0}`);
  console.log(`normal end ${normal.destroyed}`);
} catch (error) {
  const err = error as Error & { code?: string };
  console.log(`normal error ${JSON.stringify(err.message)} ${err.code}`);
}
