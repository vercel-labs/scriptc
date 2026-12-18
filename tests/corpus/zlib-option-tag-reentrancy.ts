// A rejected option's error text ("Received ...") reads the offending
// value's Symbol.toStringTag before it throws. A getter that deletes the
// option bag's member holding the only reference to that value frees it
// while the text is still being rendered. Every attempt below must report
// Node's error rather than read a freed value: the getter runs once for
// the tag, answers undefined, names the value, or throws.
import * as zlib from "node:zlib";

function attempt(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "no throw");
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code);
  }
}

const text = "hello hello hello".repeat(20);

// The options bag is built at run time, so the ladder reads it as an
// untyped bag: its member is the only reference to the tagged value.
function taggedOptions(member: string, tag: string): any {
  const holder: any = {};
  const value: any = {};
  Object.defineProperty(value, Symbol.toStringTag, {
    configurable: true,
    get() {
      delete holder.options[member];
      if (tag === "throw") throw new RangeError("toStringTag getter failed");
      return tag === "string" ? "Level" : undefined;
    },
  });
  const options: any = {};
  options[member] = value;
  holder.options = options;
  return options;
}

for (const member of ["level", "memLevel"]) {
  for (const tag of ["undefined", "string", "throw"]) {
    attempt(`${member} ${tag} tag`, () => zlib.deflateSync(text, taggedOptions(member, tag)));
  }
}
