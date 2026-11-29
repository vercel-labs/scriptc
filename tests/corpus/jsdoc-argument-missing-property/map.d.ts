export interface Box {
  readonly _tag: string
  readonly other: number
  readonly value: number
}
export declare function map<A extends Box, B>(self: A, f: (self: A) => B): B
