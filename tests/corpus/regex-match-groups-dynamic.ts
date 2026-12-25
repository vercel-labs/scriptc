// RegExp results whose producing pattern is not statically visible (built at
// run time, returned by a helper) still answer the match metadata the
// runtime computed: `groups` is the null-prototype object of the pattern's
// named captures, or undefined for a pattern without names.

const build = (a: string, b: string): string => `${a}|${b}`;

const named = new RegExp(build('(?<name>[a-z]+)', '(?<num>[0-9]+)'));
const match = named.exec('abc');
if (match === null) throw new Error('expected a match');
console.log(match.groups?.name, match.groups?.num, match.groups?.missing);
const {groups} = match;
console.log(groups?.name, groups === match.groups);

function firstMatch(source: string): RegExpExecArray | null {
  return new RegExp(build('(?<x>x+)', '(?<y>y+)')).exec(source);
}
const viaHelper = firstMatch('xxxyy');
console.log(viaHelper?.groups?.x, viaHelper?.groups?.y);
const helperNoNames = firstMatch('zzz');
console.log(helperNoNames?.groups);

const unnamed = new RegExp(build('[a-z]+', '[0-9]+'));
const unnamedMatch = unnamed.exec('hello');
console.log(unnamedMatch?.groups, unnamedMatch?.index, unnamedMatch?.input);

const {groups: destructured} = unnamed.exec('42')!;
console.log(destructured);

try {
  const missing: RegExpExecArray | null = null;
  console.log(missing!.groups?.name);
} catch (error) {
  console.log((error as Error).name);
}

// The statically-known pattern keeps its compile-time projection.
const staticMatch = /(?<year>\d{4})-(?<month>\d{2})/.exec('2026-12');
console.log(staticMatch?.groups?.year, staticMatch?.groups?.month);
