// A destructured callback parameter over a checked-dynamic element binds
// each name at the value the member holds (string, boolean, ...), not at a
// number placeholder the checker left where it could not name the type.
function pushHit(scan) {
  const hit = { tool: 'pgrep', pattern: 'zzqq', icase: false, exact: false };
  scan.hits.push({ ...hit, argv: ['pgrep', '-f', 'zzqq'], eligible: true });
}
function findInvocations() {
  const scan = { hits: [], ambiguous: false };
  pushHit(scan);
  const seen = new Set();
  return scan.hits
    .filter((hit) => {
      const key = `${hit.tool}\0${hit.pattern}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ tool, pattern, icase, exact }) => ({ tool, pattern, icase, exact }));
}
console.log(JSON.stringify(findInvocations()));
// Nested and defaulted destructured names read their own values too.
const cells = [{ at: { row: 2, col: 'c' }, label: 'two' }];
console.log(JSON.stringify(cells.map(({ at: { row, col }, label = '?' }) => [label, row, col])));
