// Named capture groups on a match a local helper returns: the helper's one
// returned expression carries `RE.exec(s) ?? undefined`, so the compile-time
// group-name table still reaches the `.groups` read at the call site. Node
// prints the same lines.

const SEPARATED = new RegExp(`(?<word>[a-z]+)-(?<num>[0-9]+)`);

const matchSeparated = (text: string) => {
  if (!text.includes("-")) {
    return;
  }

  return SEPARATED.exec(text) ?? undefined;
};

const match = matchSeparated("abc-42");
if (match !== undefined && match.groups !== undefined) {
  console.log(match[0], match.groups["word"], match.groups["num"]);
}

const none = matchSeparated("abc42");
console.log(none === undefined);

// A helper returning a GLOBAL match: String.prototype.match with the `g`
// flag answers whole matches without a groups property, so the traced
// helper keeps that shape even though its pattern names a group.
const ALL_WORDS = /(?<word>[a-z]+)/g;
const matchWords = (text: string) => text.match(ALL_WORDS);

const words = matchWords("abc def");
if (words !== null) {
  console.log("global", words.length, words.groups === undefined, words[0], words[1]);
}
