// Buffer.from(Date) tests the typeof of the Date's Symbol.toPrimitive
// member, reads it again to call it with the "string" hint, and takes only a
// string answer: another answer leaves Buffer.from's own argument validation
// to refuse the Date. A Date without a member of its own keeps its toString
// text; an own member that is not callable shadows that inherited conversion
// and is refused the same way. An accessor therefore runs twice, and its
// second answer is the one called.
function attempt(label: string, dynamic: any, encoding?: any): void {
  try {
    const bytes = encoding === undefined ? Buffer.from(dynamic) : Buffer.from(dynamic, encoding);
    console.log(label, "ok", bytes.toString("hex"));
  } catch (error: any) {
    console.log(label, "err", error.name, error.code);
  }
}

const textSource: any = new Date(0);
Object.defineProperty(textSource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? "abc" : "wrong-hint";
  },
});
attempt("string", textSource);

const hexSource: any = new Date(0);
Object.defineProperty(hexSource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? "6364" : "wrong-hint";
  },
});
attempt("string hex", hexSource, "hex");

const numberSource: any = new Date(0);
Object.defineProperty(numberSource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? 7 : "wrong-hint";
  },
});
attempt("number", numberSource);

const nullSource: any = new Date(0);
Object.defineProperty(nullSource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? null : "wrong-hint";
  },
});
attempt("null", nullSource);

const arraySource: any = new Date(0);
Object.defineProperty(arraySource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? [65] : "wrong-hint";
  },
});
attempt("array", arraySource);

const undefinedSource: any = new Date(0);
Object.defineProperty(undefinedSource, Symbol.toPrimitive, {
  value: function (hint: string) {
    return hint === "string" ? undefined : "wrong-hint";
  },
});
attempt("undefined", undefinedSource);

const plain: any = new Date(0);
console.log("plain", Buffer.from(plain).toString() === plain.toString());

// An own member that is not callable shadows Date.prototype's conversion, so
// Buffer.from refuses the Date instead of using its text.
const numberMember: any = new Date(0);
Object.defineProperty(numberMember, Symbol.toPrimitive, { value: 7 });
attempt("own number member", numberMember);

const undefinedMember: any = new Date(0);
Object.defineProperty(undefinedMember, Symbol.toPrimitive, { value: undefined });
attempt("own undefined member", undefinedMember);

const nullMember: any = new Date(0);
Object.defineProperty(nullMember, Symbol.toPrimitive, { value: null });
attempt("own null member", nullMember);

const getterUndefined: any = new Date(0);
Object.defineProperty(getterUndefined, Symbol.toPrimitive, {
  get: function () {
    return undefined;
  },
});
attempt("getter undefined", getterUndefined);

// Node reads the member once for its typeof and again for the call: an
// accessor runs twice, and the second answer is the one that is called.
let getterReads = 0;
const getterCallable: any = new Date(0);
Object.defineProperty(getterCallable, Symbol.toPrimitive, {
  get: function () {
    getterReads++;
    const answer = getterReads === 1 ? "aa" : "bb";
    return function (hint: string) {
      return hint === "string" ? answer : "wrong-hint";
    };
  },
});
attempt("getter callable", getterCallable);
console.log("getter reads", getterReads);

let flipReads = 0;
const getterFlips: any = new Date(0);
Object.defineProperty(getterFlips, Symbol.toPrimitive, {
  get: function () {
    flipReads++;
    return flipReads === 1 ? function () { return "aa"; } : 7;
  },
});
attempt("getter non-callable second", getterFlips);
console.log("flip reads", flipReads);
