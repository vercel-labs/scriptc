// A class declares one field with a lone surrogate and one with the
// replacement character. Both names take three stored bytes, and the field
// table is sorted by those bytes: the surrogate's own WTF-8 bytes sort before
// U+FFFD's, so a lookup of either name finds the field it declares.
export {};

class Marked {
  "\ud800": string;
  "\ufffd": string;
  constructor(surrogate: string, replacement: string) {
    this["\ud800"] = surrogate;
    this["\ufffd"] = replacement;
  }
}

const marked: any = new Marked("high", "replacement");
console.log(marked["\ud800"], marked["\ufffd"]);
console.log(JSON.stringify(Object.keys(marked)));

marked.extra = 1;
console.log(marked["\ud800"], marked["\ufffd"], marked.extra);
console.log(JSON.stringify(Object.keys(marked)));

marked["\ud800"] = "second";
console.log(marked["\ud800"], JSON.stringify(marked));

delete marked.extra;
console.log(marked.extra, JSON.stringify(Object.keys(marked)));
