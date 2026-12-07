// Integer-keyed maps and sets that walk downward by a fixed stride exercise
// the direct index's lower cushion. A key landing just below the cushion used
// to force a full rescan of the index on almost every other insertion, which
// made builds quadratic. The cushion now grows geometrically across rebuilds
// and a window that cannot keep a safe cushion moves to hashing, so these
// builds stay bounded and every value, iteration order, delete, reinsert and
// clear still match Node.
const N = 2000;

function build(stride: number): Map<number, number> {
  const m = new Map<number, number>();
  for (let i = 0; i < N; i++) m.set(900000000 - i * stride, i);
  return m;
}

function summarize(label: string, m: Map<number, number>, stride: number): void {
  let sum = 0;
  let missing = 0;
  for (let i = 0; i < N; i++) {
    const v = m.get(900000000 - i * stride);
    if (v === undefined) missing++;
    else sum += v;
  }
  let order = 0;
  let prev = Infinity;
  for (const k of m.keys()) {
    if (k > prev) order++;
    prev = k;
  }
  console.log(label, m.size, sum, missing, order);
}

for (const stride of [1, 7, 8, 9, 16]) {
  const m = build(stride);
  summarize(`descending ${stride}`, m, stride);

  // Delete every third key, then reinsert half of them with new values.
  let deleted = 0;
  for (let i = 0; i < N; i += 3) deleted += m.delete(900000000 - i * stride) ? 1 : 0;
  let reinserted = 0;
  for (let i = 0; i < N; i += 6) {
    m.set(900000000 - i * stride, 1000000 + i);
    reinserted++;
  }
  let afterSum = 0;
  for (const v of m.values()) afterSum += v;
  console.log(`churn ${stride}`, deleted, reinserted, m.size, afterSum);

  // The oldest entries move after the reinserted ones in insertion order.
  let index = 0;
  let firstKey = 0;
  let lastKey = 0;
  for (const k of m.keys()) {
    if (index === 0) firstKey = k;
    lastKey = k;
    index++;
  }
  console.log(`order ${stride}`, index, firstKey, lastKey);

  m.clear();
  console.log(`clear ${stride}`, m.size, m.has(900000000));
  m.set(900000000, 7);
  m.set(900000000 - stride, 8);
  console.log(`reuse ${stride}`, m.size, m.get(900000000), m.get(900000000 - stride));
}

// A set follows the same window, including a large negative offset.
for (const stride of [1, 8, 9]) {
  const s = new Set<number>();
  for (let i = 0; i < N; i++) s.add(-7000000000000 - i * stride);
  let hits = 0;
  for (let i = 0; i < N; i++) if (s.has(-7000000000000 - i * stride)) hits++;
  for (let i = 0; i < N; i += 2) s.delete(-7000000000000 - i * stride);
  let sum = 0;
  for (const k of s) sum += (k % 1000 + 1000) % 1000;
  console.log(`set ${stride}`, s.size, hits, sum);
}

// A compact window far from zero keeps its direct index across a clear.
const far = new Map<number, number>();
for (let i = 0; i < 512; i++) far.set(4503599627370000 + i, i);
let farSum = 0;
for (const v of far.values()) farSum += v;
far.delete(4503599627370007);
console.log("far", far.size, farSum, far.has(4503599627370007), far.get(4503599627370008));
