// An exec result whose binding is written by an assignment expression can
// escape through that expression's value; every reader of the escaped value
// observes the captures Node's result carries.
const re = /(a)(b)/;

let m: RegExpExecArray | null = null;
const assigned = (m = re.exec("ab"));
console.log("paren-capture", String(assigned![1]));

let n: RegExpExecArray | null = null;
let x: RegExpExecArray | null = null;
x = n = re.exec("ab");
console.log("chain-capture", String(x![2]));

let d: RegExpExecArray | null = null;
const passed = (d = re.exec("ab"));
console.log("argument-capture", String(passed![1]));

function captureOne(parts: RegExpExecArray | null): string {
  return String(parts![1]);
}
let w: RegExpExecArray | null = null;
console.log("call-argument", captureOne(w = re.exec("ab")));
