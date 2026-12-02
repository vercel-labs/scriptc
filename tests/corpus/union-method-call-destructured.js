// A destructured JS array literal widens its second element to `string | number`
// (no annotation, no `as const`); `regions.split(" ")` calls the string method
// on the string rows exactly as Node does, instead of deferring the call.
for (const [day, regions] of [[0, "AG AS"], [5, "MV"]]) {
  for (const region of regions.split(" ")) console.log(day, region);
}
