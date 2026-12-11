// Lookahead, lookbehind and backreferences on ASCII subjects keep exact
// ECMAScript capture semantics: captures inside a positive lookahead
// survive its success and unwind past it, a negative lookahead always
// unwinds, a lookbehind runs right to left, and a backreference copies the
// first participating capture (or matches empty when none participates).
export {};

function show(pattern: RegExp, text: string): void {
  const m = pattern.exec(text);
  if (m === null) {
    console.log("null", pattern.source, JSON.stringify(text));
    return;
  }
  const caps: string[] = [];
  for (let i = 0; i < m.length; i++) caps.push(m[i] === undefined ? "-" : JSON.stringify(m[i]));
  console.log(caps.join("|"), m.index, pattern.source, JSON.stringify(text));
}

// Positive lookahead captures are kept; a later outer backtrack past the
// lookahead restores them.
show(/(?=(a+))a*b\1/, "aaabaaa");
show(/^(?=(a+))a*(b)/, "aaab");

// Negative lookahead captures must not survive.
show(/(?!(a+))a+/, "aaa");
show(/(?!(a+))b/, "aaa");
show(/(?!(?:a|b))c/, "abc");

// Variable-length lookbehind, evaluated right to left.
show(/(?<=ab+)c/, "abbbc");
show(/(?<=a(b+))c/, "abbbc");
show(/(?<!(a|ab))c/, "abc");
show(/(?<=(a)?b)c/, "bc");
show(/(?<=(a)?b)c/, "abc");

// Forward and backward backreferences, including case folding.
show(/(\w+)\s+\1/, "hello hello");
show(/(\w+)\s+\1/i, "Hello hELLo");
show(/(a)(b)\2\1/, "abba");
show(/(?:(?<x>a)|(?<x>b))\k<x>/, "aa");
show(/(?:(?<x>a)|(?<x>b))\k<x>/, "bb");
show(/(a)?b\1/, "b");
show(/(a)?b\1/, "ab");
show(/(a*)\1b/, "aab");

// A group reset inside a loop leaves no backreference behind.
show(/(?:(a)|b)+\1/, "aba");
show(/(?:(a)|b)+\1/, "abb");

// Lazy loops and their continuations, including the subject's end.
show(/[\s\S]*?END/, "one two END three END");
show(/[\s\S]*?(END|$)/, "no terminator");
show(/a.*?b/, "axxbxxb");
show(/a.*?b/y, "axxbxxb");

// Alternations with disjoint and overlapping first bytes keep source order.
show(/Array|Function|Object|String|Number|Boolean|Symbol|BigInt|Promise|Map|Set|WeakMap|unknown/, "a Function and a Set");
show(/(a|ab)(bc|c)/, "abc");
show(/(a|ab)(b|bc)/, "abc");
show(/curl|bot|spider/i, "Mozilla SPIDER");

// The literal-prefix shapes: a required run at the start of every match.
show(/-->[\s\S]*$/, "text --> comment");
show(/<\!--[\s\S]*?-->/, "a <!-- b --> c");
show(/https?:\/\/(\w+)/, "see https://example.org/x");

// Global and sticky loops exercise the same paths repeatedly.
const re = /(?<=ab)(\w+)(?=\d)/g;
let m: RegExpExecArray | null = null;
while ((m = re.exec("ab_x1 abyy22 ab9")) !== null) console.log("global", m[0], m[1], m.index, re.lastIndex);

const sticky = /(?<=(a))b/y;
sticky.lastIndex = 1;
console.log("sticky", sticky.exec("ab")?.[1], sticky.lastIndex);

// A greedy loop before a lookahead is never possessive: giving characters
// back can change what the lookahead sees.
show(/a+(?=a)b/, "aab");
show(/a+(?=a)/, "aa");
show(/a*(?=a)/, "a");
show(/a+(?=a)b/, "aaab");
show(/a*(?=a)b/, "aab");
show(/a+(?=ab)$/, "aaab");
show(/a+(?!b)a/, "aaab");
