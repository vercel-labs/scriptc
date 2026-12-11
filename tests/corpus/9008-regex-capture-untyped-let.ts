// A regex capture group that did not participate reads as undefined even
// though the checker types it string. An unannotated let storing such a
// value (directly or through `||`) must hold undefined, not narrow it away.
const m = /a(b)?/.exec("a");
let g;
g = m![1] || m![2];
console.log(g === undefined ? "undefined" : g);

const hit = /a(b)/.exec("ab");
let h;
h = hit![1] || hit![2];
console.log(h === undefined ? "undefined" : h);

const nums: number[] = [7];
let n;
n = nums[5];
console.log(n === undefined ? "missing" : n + 1);
