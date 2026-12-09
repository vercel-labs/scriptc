// A split result read only through a canonical indexed loop (and `.length`)
// never builds its array: the pieces stream one at a time. The observable
// values are the same strings; an escaping use falls back to the array.

function countsByWord(text: string): string {
  const counts = new Map<string, number>();
  const parts = text.split(" ");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const seen = counts.get(part);
    counts.set(part, seen === undefined ? 1 : seen + 1);
  }
  return counts.size + ":" + parts.length;
}

function sliceLooks(text: string): string {
  const rows = text.split("\n");
  let out = "";
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const first = row.indexOf(",");
    const second = row.indexOf(",", first + 1);
    if (first < 0) continue;
    out += row.slice(0, first) + "/" + row.slice(first + 1, second) + ";";
  }
  return out;
}

function codeUnits(text: string): string {
  // An empty separator splits into UTF-16 code units, astral pairs
  // included (each half stays a lone surrogate).
  const units = text.split("");
  const seen: string[] = [];
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    seen.push(unit.length + ":" + unit.charCodeAt(0));
  }
  return seen.join(" ");
}

function limited(text: string): string {
  const pieces = text.split(",", 3);
  let out = "";
  for (let i = 0; i < pieces.length; i++) {
    out += "[" + pieces[i] + "]";
  }
  return out + " " + pieces.length;
}

function escaping(text: string): string {
  // The array escapes (`push`, `join`), so the ordinary eager array is
  // built and every value is the same as Node's.
  const parts = text.split(" ");
  parts.push("added");
  let n = 0;
  for (let i = 0; i < parts.length; i++) n += parts[i].length;
  return n + ":" + parts.join("|");
}

console.log(countsByWord("a b a c b a"));
console.log(countsByWord(""));
console.log(sliceLooks("1,2,x\n3,4,y\nnone\n5,6,z"));
console.log(codeUnits("aé😀"));
console.log(limited("p,q,r,s,t"));
console.log(limited(""));
console.log(escaping("one two"));

// Writing the loop counter inside the body keeps the eager array: the
// streamed cursor always yields the next piece, so a body that moves `i`
// would run iterations the original loop skips.
function counterSetter(text: string): string {
  const parts = text.split(" ");
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const q = (i = 3);
    out += p + (q === 3 ? "" : "?");
  }
  return out;
}

function counterCompound(text: string): string {
  const parts = text.split(" ");
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const q = (i += 2);
    out += p + q;
  }
  return out;
}

function counterInc(text: string): string {
  const parts = text.split(" ");
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    out += p + (i++ >= 0 ? "" : "?");
  }
  return out;
}

console.log(counterSetter("a b c d"));
console.log(counterCompound("a b c d e"));
console.log(counterInc("a b c d"));
