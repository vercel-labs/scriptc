// An undeclared member written through `as any` is an own property Node's
// JSON.stringify sees: a toJSON assigned that way runs and its result is
// what serializes, so a record can redact fields at serialization time.
interface Row {
  id: string;
  secret: string;
}

const row: Row = { id: "1", secret: "s3cret" };
(row as any).toJSON = () => ({ id: row.id, redacted: true });
console.log(JSON.stringify(row));
console.log(Object.keys(row).join(","));

// The same toJSON behind an index-signature record: the traversal has to
// follow the index value type to see the extended row, or the static writer
// serializes its declared fields and leaks the secret.
type Rows = Record<string, Row>;
const rows: Rows = {};
rows["k"] = row;
console.log(JSON.stringify(rows));
