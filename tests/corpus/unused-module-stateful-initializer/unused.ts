let inst: number | undefined;
const state: Record<string, never> = {};
const component = {
  name: "unused",
  root(): number {
    return (inst ??= 3);
  },
  state,
};

export function unused(n: number): number {
  return component.root() + n;
}
