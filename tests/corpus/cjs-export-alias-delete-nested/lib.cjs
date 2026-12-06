'use strict';

const config = { flag: true, label: 'cfg' };
exports.config = config;
exports.configAgain = config;
exports.mode = 'dev';
exports.hello = function () {
  return 'hi from dev';
};
