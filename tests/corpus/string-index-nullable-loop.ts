// A method whose string parameter is passed an array element (stored as
// string | undefined) reads it with `s[i]` inside a loop whose guard proves
// the index in bounds. The read names code units and never takes the
// checked-dynamic path; output matches Node.

class Joiner {
  parts: string[] = [];

  copy(s: string): void {
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 0x22) out += '\\"';
      else if (c === 0x5c) out += "\\\\";
      else if (c < 0x20) out += "\\u00" + "0123456789abcdef"[c >> 4] + "0123456789abcdef"[c & 15];
      else out += s[i];
    }
    this.parts.push(out);
  }
}

const words: Array<string> = ['say "hi"', "back\\slash", "line\nbreak", "ctl\u0001char", "plain"];
const j = new Joiner();
for (let i = 0; i < words.length; i++) j.copy(words[i]);
console.log(j.parts.length);
console.log(j.parts.join("|"));

// Out-of-range reads are still undefined and append as Node spells them.
function at(s: string, i: number): string {
  return s[i] + "!";
}
console.log(at("abc", 1), at("abc", 9), at("abc", -1), at("abc", 1.5));
