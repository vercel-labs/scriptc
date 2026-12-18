// A pattern built from a doubling chain of const strings: each fold follows
// the const initializers once per binding, so shared references stay one
// fold per binding instead of re-expanding every prefix.
const a0 = "ab";
const a1 = a0 + a0;
const a2 = a1 + a1;
const a3 = a2 + a2;
const a4 = a3 + a3;
const a5 = a4 + a4;
const re = new RegExp(`(?<w>${a5})`);
const m = re.exec(a5);
if (m !== null && m.groups !== undefined) console.log(m.groups["w"].length, re.source.length);
