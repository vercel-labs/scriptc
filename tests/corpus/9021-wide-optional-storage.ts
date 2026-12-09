// Storage wider than one arm beside undefined keeps its absent arm when a
// missing element read fills it: arithmetic gives NaN, printing undefined.
const nums: number[] = [];
const far = 5;
function measure(): void {
  let code: number | string | undefined;
  code = nums[far];
  console.log(code, code + 1, `${code}`, code === undefined);
}
measure();
