// Function.prototype.toString over a function whose source holds regular
// expression literals: a quote inside a regex, a slash inside its character
// class and a division slash are regex or operator text, not string starts
// or comment starts, so a later annotation is still blanked from its colon.
function patterns(b: number): string {
  const cls = /[a/b]+/g;
  const half = "abcd".length / 2;
  const quoted = /"/;
  const later:
    // the annotation follows a comment line
    number = b;
  const single = /'/;
  const afterReturn = (() => {
    return /"\/"/;
  })();
  const templated = `${/"/.source} https://example.dev`;
  return `${cls.source}${half}${quoted.source}${later}${single.source}${afterReturn.source}${templated}`;
}
const patternsValue: any = patterns;
console.log(String(patternsValue));

function divided(a: number, b: number): number {
  const ratio = a / b;
  const regexSlash = /a\/b/;
  return ratio + regexSlash.source.length;
}
const dividedValue: any = divided;
console.log(String(dividedValue));
