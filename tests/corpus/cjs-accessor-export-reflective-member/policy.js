'use strict';
let flag = true;
module.exports = {
  get allow() {
    return flag;
  },
  setup() {
    Object.defineProperty(exports, "check", { value: 1 });
  }
};
