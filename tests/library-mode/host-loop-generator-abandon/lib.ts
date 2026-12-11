// A generator started and abandoned mid-iteration: its frame is suspended
// and the generator value is dropped. Host-loop shutdown must unwind it
// through the generator path (never as an async fiber with no promise).
function* values(): Generator<number> {
  try {
    yield 1;
    yield 2;
  } finally {
    // Deliberately not required to run on shutdown.
  }
}

export function abandon(): void {
  const iterator = values();
  iterator.next(); // suspend at the first yield
  // iterator goes out of scope: the generator value is released here.
}
