// A build refuses this program: a possibly-missing element widens the
// parameter of `truncate`, then of the NoThrow `widthOf`, whose length read
// can throw. Coverage must report the same SC7001 blocker, so a
// --fail-on gate never passes a program a build rejects.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function truncate(text: string, columns: number): string {
  return widthOf(text) <= columns ? text : "";
}

const names = ["alpha", undefined] as unknown as string[];
names.forEach((name, index) => {
  const picked = names[index];
  console.log(truncate(picked, 4), name);
});
