// A library build links the adoption unit (libraryArchiveFeatures), so a
// dynamic value taken as a native collection key keeps its identity there:
// adding the same value twice stores one key, as Node's Set does. `parse`
// reaches such a conversion on the JSON value it hands the internal store.
type Row = { id: number; tag: string };

function store(value: any): number {
  const rows = new Set<Row>();
  rows.add(value);
  rows.add(value);
  return rows.size;
}

export function parse(json: string): number {
  return store(JSON.parse(json));
}
