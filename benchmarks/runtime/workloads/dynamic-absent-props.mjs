// Untyped JavaScript that tests optional props the way a component does
// (`props.style !== undefined`): five reads per iteration of keys that the
// JSON.parse'd props records lack, plus one present key so the loop's result
// depends on the records. Argument: the number of iterations.
const rounds = Number(process.argv[2] ?? "2000000");

const props = JSON.parse(
  '[{"id":1,"title":"a","href":"/a"},{"id":2,"title":"b","href":"/b"},' +
    '{"id":3,"title":"c","href":"/c"},{"id":4,"title":"d","href":"/d"}]',
);

function optionalCount(p) {
  let set = 0;
  if (p.style !== undefined) set++;
  if (p.className !== undefined) set++;
  if (p.onClick !== undefined) set++;
  if (p.children !== undefined) set++;
  if (p.disabled !== undefined) set++;
  return set + p.id;
}

let total = 0;
for (let i = 0; i < rounds; i++) total += optionalCount(props[i & 3]);
console.log(total);
