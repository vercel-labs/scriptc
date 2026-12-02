// The JavaScript spelling of the dynamic-regex groups read: the binding
// path stays checked-dynamic, so a named group the pattern did not
// participate in reads undefined and the object itself has a null
// prototype, as Node's groups object does.

const separator = '|';

function matcher(parts) {
  return new RegExp(parts.join(separator));
}

function run(source) {
  const match = matcher(['(?<word>[a-z]+)', '(?<digits>[0-9]+)']).exec(source);
  if (!match) return 'no match';
  const {groups} = match;
  return `${groups.word}:${groups.digits}:${groups.absent}:${Object.getPrototypeOf(groups) === null}`;
}

console.log(run('abc'));
console.log(run('123'));
console.log(run('a1'));
console.log(matcher(['[a-z]+']).exec('plain').groups);

let single = 'unset';
{
  const {groups} = matcher(['(?<only>only)']).exec('only');
  single = groups.only;
}
console.log(single);
