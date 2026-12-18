// Leaving a for-await loop early destroys the stream with an AbortError:
// the error is observable through stream.errored, and its name is the
// error's own ("AbortError", not the plain Error class's).
import { Readable } from "node:stream";

const readable = Readable.from([1, 2, 3]);
const seen = [];
for await (const value of readable) {
  seen.push(value);
  if (value === 1) break;
}
console.log("seen", seen.join(","), readable.destroyed);
console.log("errored", readable.errored && readable.errored.name, readable.errored && readable.errored.code);
console.log("errored message", readable.errored && readable.errored.message);
console.log("errored keys", Object.keys(readable.errored).join(","));
console.log("errored own", Object.getOwnPropertyNames(readable.errored).join(","));
// Node's AbortError.name is own, writable, configurable and enumerable, so
// Object.keys and JSON.stringify include it. A caught error reaches the
// descriptor read the compiler lowers.
try {
  throw readable.errored;
} catch (error) {
  const nameDescriptor = Object.getOwnPropertyDescriptor(error, "name");
  console.log(
    "errored name descriptor",
    nameDescriptor.value,
    nameDescriptor.writable,
    nameDescriptor.enumerable,
    nameDescriptor.configurable,
  );
  console.log("errored json", JSON.stringify(error));
}

