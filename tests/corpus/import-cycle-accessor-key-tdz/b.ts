import { TAG } from "./a.ts";
export const early = {
  get [TAG]() {
    return 1;
  },
};
