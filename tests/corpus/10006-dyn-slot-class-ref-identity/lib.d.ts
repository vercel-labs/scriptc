export declare class Engine {
  speed: number;
  constructor();
  stop(): void;
}
export interface Ref {
  current: Engine | null;
}
export function make(): Ref;
export function read(): Ref;
