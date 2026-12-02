export interface Ref {
  current: string | null;
}
export function make(): Ref;
export function read(): Ref;
