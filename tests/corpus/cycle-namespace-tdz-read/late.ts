import * as Early from "./early.ts";

export function readLater(): string {
  try {
    return String(Early.later);
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}
export function readClass(): string {
  try {
    return String(new Early.Later());
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}
export function readAlias(): string {
  try {
    return String(Early.alias);
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}
export function readTypeof(): string {
  try {
    return typeof Early.later;
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}
export function readTypeofAlias(): string {
  try {
    return typeof Early.alias;
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}
export const useEarly = (): number => Early.three;
