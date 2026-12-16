// A checked conversion of a dynamic array while its own callback loop is
// running builds a copy: adopting the array in place would replace the
// dynamic payload the suspended native loop is still reading.
const xs: any[] = [1, 2, 3];
const seen: string[] = [];
xs.forEach((v: any, i: number, arr: any[]) => {
  const typed: number[] = arr;
  seen.push(i + ":" + v + "/" + typed.length);
});
console.log(seen.join(" "));
console.log(xs.length, xs.join(","));
