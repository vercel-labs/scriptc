// Function.prototype.toString over the program's own functions: Node prints
// the text from the first token that survives the TypeScript syntax's
// erasure, so an erased modifier's line break, blank line and the indentation
// that follow it are not part of the text, a class's `implements` clause
// prints as blanks, and a constructor overload signature does too. Inside
// either erased range the source's own whitespace still prints: only the
// clause's and the signature's characters themselves are padded, each with
// whitespace as long in UTF-8 as the character it replaces.

export
function exportedNewline(x: number) { return x; }
const exportedNewlineValue: any = exportedNewline;
console.log(String(exportedNewlineValue));

export	function exportedTab(x: number) { return x; }
const exportedTabValue: any = exportedTab;
console.log(String(exportedTabValue));

export

function exportedBlankLine(x: number) { return x; }
const exportedBlankLineValue: any = exportedBlankLine;
console.log(String(exportedBlankLineValue));

export
default
function exportedDefault(x: number) { return x; }
const exportedDefaultValue: any = exportedDefault;
console.log(String(exportedDefaultValue));

class Modifiers {
  static
  staticNewline(x: number) { return x; }
}
const staticNewlineValue: any = Modifiers.staticNewline;
console.log(String(staticNewlineValue));

interface Shape {
  size: number;
}

interface Café {
  size: number;
}

interface 𝒮hape {
  size: number;
}

function withImplements() {
  class Circle implements Shape {
    size: number = 1;
  }
  return Circle;
}
const withImplementsValue: any = withImplements;
console.log(String(withImplementsValue));

function withClassExpression() {
  const Square = class implements Shape {
    size: number = 3;
  };
  return Square;
}
const withClassExpressionValue: any = withClassExpression;
console.log(String(withClassExpressionValue));

// The clause's characters are blanked, the whitespace between them is not: the
// tab that indents the clause's line prints as a tab.
function withTabbedClause() {
  class Rounded implements
	Shape {
    size: number = 4;
  }
  return Rounded;
}
const withTabbedClauseValue: any = withTabbedClause;
console.log(String(withTabbedClauseValue));

// A line separator is whitespace too (U+2028 between `implements` and the
// type name), and it prints where Node keeps it.
function withLineSeparatorClause() {
  class Separated implements Shape {
    size: number = 5;
  }
  return Separated;
}
const withLineSeparatorClauseValue: any = withLineSeparatorClause;
console.log(String(withLineSeparatorClauseValue));

// An `extends` clause is runtime code: only the `implements` clause beside it
// leaves the text.
function withExtends() {
  class Base {
    size: number = 0;
  }
  class Derived extends Base implements Shape {}
  return Derived;
}
const withExtendsValue: any = withExtends;
console.log(String(withExtendsValue));

function withConstructorOverloads() {
  class Pair {
    constructor(a: number);
    constructor(a?: number) {}
    size: number = 2;
  }
  return Pair;
}
const withConstructorOverloadsValue: any = withConstructorOverloads;
console.log(String(withConstructorOverloadsValue));

// The tab inside the overload's signature is whitespace inside an erased
// range: it prints as a tab.
function withTabbedOverload() {
  class Labeled {
    constructor(	label: string);
    constructor(label?: string) {}
    label: string = "";
  }
  return Labeled;
}
const withTabbedOverloadValue: any = withTabbedOverload;
console.log(String(withTabbedOverloadValue));

// A non-ASCII character in an erased range pads to whitespace of its UTF-8
// length: U+00A0 for `é`, U+2002 for each of `名前`, and a space then U+FEFF
// for `𝒮`.
function withNonAsciiClause() {
  class Accented implements Café {
    size: number = 6;
  }
  return Accented;
}
const withNonAsciiClauseValue: any = withNonAsciiClause;
console.log(String(withNonAsciiClauseValue));

function withAstralClause() {
  class Astral implements 𝒮hape {
    size: number = 7;
  }
  return Astral;
}
const withAstralClauseValue: any = withAstralClause;
console.log(String(withAstralClauseValue));

function withNonAsciiOverload() {
  class Named {
    constructor(名前: string);
    constructor(name?: string) {}
    size: number = 8;
  }
  return Named;
}
const withNonAsciiOverloadValue: any = withNonAsciiOverload;
console.log(String(withNonAsciiOverloadValue));

function withNonAsciiAnnotation(value: Café) {
  return value;
}
const withNonAsciiAnnotationValue: any = withNonAsciiAnnotation;
console.log(String(withNonAsciiAnnotationValue));
