'use strict';

/** @param {() => void} callback */
export function choose(callback) {
  if (callback()) return 'callback';
  return 'none';
}
