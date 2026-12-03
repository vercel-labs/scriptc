// A package record whose pruned property initializer reads another package
// record: the member is gone from the compiled shape only if the program
// reads it directly. The initializer still runs when the literal is built,
// so its read must keep `hidden` in Source's shape.
export interface Source {
  used: number;
  hidden: number;
}
export const source: Source = { used: 1, hidden: 2 };
export interface Holder {
  kept: number;
  pruned: number;
}
export const holder: Holder = {
  kept: 10,
  pruned: (() => {
    console.log("pruned reads", source.hidden);
    return 1;
  })(),
};
