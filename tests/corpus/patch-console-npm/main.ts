// patch-console 2.0.0 (the published package, compiled from its own
// JavaScript) replaces every console method while a callback is installed
// and restores the saved methods afterwards. A replacement is the bound
// method of a Console writing to two PassThrough streams whose write
// methods the package replaces as well.
import patchConsole from 'patch-console';

const methods = [
  'assert',
  'count',
  'countReset',
  'debug',
  'dir',
  'dirxml',
  'error',
  'group',
  'groupCollapsed',
  'groupEnd',
  'info',
  'log',
  'table',
  'time',
  'timeEnd',
  'timeLog',
  'trace',
  'warn',
] as const;

const captured: string[] = [];
const restore = patchConsole((stream, data) => {
  captured.push(stream + ':' + data);
});

console.log('values ' + methods.every((method) => typeof (console as any)[method] === 'function'));
console.log('object', { a: 1, b: 'two' });
console.info('info line');
console.warn('warn line');
console.error('error line');

restore();
console.log('restored ' + (typeof console.log === 'function'));
process.stdout.write(captured.join('\n') + '\n');
