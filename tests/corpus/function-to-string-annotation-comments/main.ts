// Function.prototype.toString blanks a TypeScript annotation's leading
// comments along with the annotation (trailing comments after the type
// stay), keeping the line breaks Node's type stripping preserves.
function leading(x: /* the number */ number): void {}
function trailing(x: number /* kept */): void {}
function multiline(x: /* one
 two */ number): void {}
function lineComment(
  x: // the number
  number,
): void {}
function twoComments(x: /* before */ /* after */ string): void {}

const values: any[] = [leading, trailing, multiline, lineComment, twoComments];
for (const value of values) console.log(String(value));
