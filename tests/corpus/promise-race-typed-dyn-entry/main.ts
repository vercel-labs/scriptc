// An explicitly typed Promise.race over a checked-dynamic entry: the parsed
// record fulfills the race, and the checked conversion validates it into the
// declared element type before any native field load reads it.
type Row = { value: number };

function makeEntry(): any {
  return JSON.parse('{"value": 7}');
}

async function main(): Promise<void> {
  const row = await Promise.race<Row>([makeEntry()]);
  console.log(row.value, typeof row.value);
}

main();
