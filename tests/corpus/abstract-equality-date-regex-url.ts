// Loose equality over Date, RegExp, and URL compares references, exactly as
// === does, including when the operands arrive through optional union arms.
// Two references to one object are equal; two objects built from equal
// contents are not.
const dObj = new Date(0);
const d1 = dObj as Date | null;
const d2 = dObj as Date | undefined;
const d3 = new Date(0) as Date | null;
const dn = null as Date | null;
const du = undefined as Date | undefined;
console.log(d1 == d2, d1 == d3, d1 != d3, dn == du, dn == d1);

const rObj = /abc/;
const r1 = rObj as RegExp | null;
const r2 = rObj as RegExp | undefined;
const r3 = /abc/ as RegExp | null;
const rn = null as RegExp | null;
const ru = undefined as RegExp | undefined;
console.log(r1 == r2, r1 == r3, r1 != r3, rn == ru, rn == r1);

const uObj = new URL("https://example.com");
const u1 = uObj as URL | null;
const u2 = uObj as URL | undefined;
const u3 = new URL("https://example.com") as URL | null;
const un = null as URL | null;
const uu = undefined as URL | undefined;
console.log(u1 == u2, u1 == u3, u1 != u3, un == uu, un == u1);

// Standalone same-kind pairs take the identity path too.
const rd = /x/ as RegExp;
const rd2 = /x/ as RegExp;
const dd = new Date(1) as Date;
const dd2 = new Date(1) as Date;
const uu1 = new URL("https://example.org") as URL;
const uu2 = new URL("https://example.org") as URL;
console.log(rd == rd, rd != rd, rd == rd2, rd != rd2);
console.log(dd == dd, dd != dd, dd == dd2, dd != dd2);
console.log(uu1 == uu1, uu1 != uu1, uu1 == uu2, uu1 != uu2);
