import * as Late from "./late.ts";

export const deferred: string = Late.readLater();
export const classRead: string = Late.readClass();
export const aliasRead: string = Late.readAlias();
export const typeofRead: string = Late.readTypeof();
export const typeofAlias: string = Late.readTypeofAlias();
export { x as alias };
export const three: number = 3;
export const later: string = "later";
export class Later {}
const x: number = 1;
