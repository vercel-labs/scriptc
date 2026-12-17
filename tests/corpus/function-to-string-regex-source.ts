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
  const grouped = (a + b) / 2;
  const called = Math.max(a, b) / 2;
  const regexSlash = /a\/b/;
  return ratio + grouped + called + regexSlash.source.length;
}
const dividedValue: any = divided;
console.log(String(dividedValue));

// A regex can open the unbraced body of an if, else, while or for: the `/`
// after the header's `)` (or after do/else) is a regex's opening slash, and
// its quotes stay regex text, so the annotation after a comment line still
// loses only its own syntax.
function afterIf(flag: boolean, text: string): string {
  if (flag) /"/.test(text);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterIfValue: any = afterIf;
console.log(String(afterIfValue));

function afterElse(flag: boolean, text: string): string {
  if (flag) text += "!";
  else /'/.test(text);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterElseValue: any = afterElse;
console.log(String(afterElseValue));

function afterWhile(text: string): string {
  while (false) /"/.test(text);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterWhileValue: any = afterWhile;
console.log(String(afterWhileValue));

function afterFor(text: string): string {
  for (let i = 0; i < 0; i++) /'/.test(text);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterForValue: any = afterFor;
console.log(String(afterForValue));

function afterDo(text: string): string {
  do /"/.test(text);
  while (false);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterDoValue: any = afterDo;
console.log(String(afterDoValue));

// A regex statement can follow a block's closing brace: the `/` after
// `if (flag) { }` and after a function declaration opens a regex literal,
// so its quotes stay regex text and the annotation after a comment line is
// still erased from its colon.
function afterBlock(flag: boolean, text: string): string {
  if (flag) { } /"/.test(text);
  function inner(): void {}
  /'/.test(text);
  const later:
    // the annotation follows a comment line
    number = 1;
  return `${later}`;
}
const afterBlockValue: any = afterBlock;
console.log(String(afterBlockValue));
