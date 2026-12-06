// A discarded exec assignment's result may still skip unread captures: the
// statement, for-initializer, void and non-final comma forms expose no
// escaped value, while the reads of the binding keep what they observe.
const re = /(a)(b)/;
function noop(): void {}

let m: RegExpExecArray | null = null;
m = re.exec("ab");
console.log("statement", String(m![1]));

let k: RegExpExecArray | null = null;
const commaValue = (noop(), (k = re.exec("ab")));
console.log("comma-escape", String(commaValue![2]));

let q: RegExpExecArray | null = null;
console.log("comma-left", String(((q = re.exec("ab")), q![1])));

let z: RegExpExecArray | null = null;
void (z = re.exec("ab"));
console.log("void-assigns", z === null ? "null" : z[0]);

let v: RegExpExecArray | null = null;
for (v = re.exec("ab"); false; ) {
}
console.log("for-init", String(v![1]));
