/* Unwinding a scope that holds many owned bindings: when a call in a later
 * initializer throws, the shared cleanup chain releases every live binding
 * exactly once. Node is the oracle for the printed values and error
 * messages; the sanitized lane runs ASan and the RC audit over the same
 * releases. */
const log: string[] = [];

function take(n: number): string {
  if (n === 37 || n === 112) throw new Error("boom " + n);
  log.push("v" + n);
  return "v" + n;
}

function wide(limit: number): number {
  let a0 = take(limit + 0);
  let a1 = take(limit + 1);
  let a2 = take(limit + 2);
  let a3 = take(limit + 3);
  let a4 = take(limit + 4);
  let a5 = take(limit + 5);
  let a6 = take(limit + 6);
  let a7 = take(limit + 7);
  let a8 = take(limit + 8);
  let a9 = take(limit + 9);
  let a10 = take(limit + 10);
  let a11 = take(limit + 11);
  let a12 = take(limit + 12);
  let a13 = take(limit + 13);
  let a14 = take(limit + 14);
  let a15 = take(limit + 15);
  let a16 = take(limit + 16);
  let a17 = take(limit + 17);
  let a18 = take(limit + 18);
  let a19 = take(limit + 19);
  let a20 = take(limit + 20);
  let a21 = take(limit + 21);
  let a22 = take(limit + 22);
  let a23 = take(limit + 23);
  let a24 = take(limit + 24);
  let a25 = take(limit + 25);
  let a26 = take(limit + 26);
  let a27 = take(limit + 27);
  let a28 = take(limit + 28);
  let a29 = take(limit + 29);
  let a30 = take(limit + 30);
  let a31 = take(limit + 31);
  let a32 = take(limit + 32);
  let a33 = take(limit + 33);
  let a34 = take(limit + 34);
  let a35 = take(limit + 35);
  let a36 = take(limit + 36);
  let a37 = take(limit + 37);
  let a38 = take(limit + 38);
  let a39 = take(limit + 39);
  return a0.length + a39.length + (a37 === a37 ? 0 : 1) + (a38 === a38 ? 0 : 1);
}

function handled(limit: number): number {
  try {
    let h0 = take(limit + 0);
    let h1 = take(limit + 1);
    let h2 = take(limit + 2);
    let h3 = take(limit + 3);
    let h4 = take(limit + 4);
    let h5 = take(limit + 5);
    let h6 = take(limit + 6);
    let h7 = take(limit + 7);
    let h8 = take(limit + 8);
    let h9 = take(limit + 9);
    let h10 = take(limit + 10);
    let h11 = take(limit + 11);
    let h12 = take(limit + 12);
    let h13 = take(limit + 13);
    let h14 = take(limit + 14);
    let h15 = take(limit + 15);
    let h16 = take(limit + 16);
    let h17 = take(limit + 17);
    let h18 = take(limit + 18);
    let h19 = take(limit + 19);
    let h20 = take(limit + 20);
    let h21 = take(limit + 21);
    let h22 = take(limit + 22);
    let h23 = take(limit + 23);
    let h24 = take(limit + 24);
    let h25 = take(limit + 25);
    let h26 = take(limit + 26);
    let h27 = take(limit + 27);
    let h28 = take(limit + 28);
    let h29 = take(limit + 29);
    let h30 = take(limit + 30);
    let h31 = take(limit + 31);
    let h32 = take(limit + 32);
    let h33 = take(limit + 33);
    let h34 = take(limit + 34);
    let h35 = take(limit + 35);
    let h36 = take(limit + 36);
    let h37 = take(limit + 37);
    let h38 = take(limit + 38);
    let h39 = take(limit + 39);
    return h0.length + h39.length + (h37 === h37 ? 0 : 1) + (h38 === h38 ? 0 : 1);
  } catch (e) {
    return -(e as Error).message.length;
  }
}

function nested(limit: number): number {
  let outer = take(limit + 0);
  if (outer.length > 1) {
    let inner0 = take(limit + 37);
    let inner1 = take(limit + 1);
    return outer.length + inner0.length + inner1.length;
  }
  return outer.length;
}

function withFinally(limit: number): string {
  let head = take(limit + 0);
  try {
    const body = take(limit + 112);
    return head + ":" + body;
  } finally {
    log.push("finally");
  }
}

console.log("wide ok", wide(200));
try {
  console.log("wide threw", wide(0));
} catch (e) {
  console.log("wide threw", (e as Error).message);
}
console.log("log", log.join(","));
log.length = 0;
console.log("handled", handled(200), handled(0), handled(100));
console.log("log", log.join(","));
log.length = 0;
console.log("nested ok", nested(200));
try {
  console.log("nested threw", nested(0));
} catch (e) {
  console.log("nested threw", (e as Error).message);
}
console.log("log", log.join(","));
log.length = 0;
try {
  withFinally(0);
} catch (e) {
  console.log("finally threw", (e as Error).message);
}
console.log("finally ok", withFinally(200));
console.log("log", log.join(","));
