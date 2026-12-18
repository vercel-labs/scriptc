let state: number | undefined = 1;

if (state === 1) {
  throw new Error("boom");
}

export function unused(): number {
  return state ?? 0;
}
