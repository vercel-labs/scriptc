// A declared `T | undefined` binding assigned a read the checker types T
// still holds undefined for a missing element. Its narrowed uses keep that
// arm: printing shows undefined, arithmetic gives NaN, and an array literal
// holds undefined.
const nums: number[] = [];
const far = 5;

let code: number | undefined = 0;
code = nums[far];
console.log(code, code + 1, `${code}`, [code], code === undefined);

let late: number | undefined;
late = nums[far];
console.log(late ?? "none", late === undefined);

let branch: number | undefined = 1;
if (nums.length === 0) branch = nums[far];
console.log(branch, typeof branch);
