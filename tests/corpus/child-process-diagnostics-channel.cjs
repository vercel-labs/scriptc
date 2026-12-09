// node:child_process publishes the process-global 'child_process'
// diagnostics channel as a ChildProcess is constructed: spawn, exec,
// execFile and fork all construct one, so a subscriber sees { process }
// before the child's 'spawn' event. The published child is the caller's own
// ChildProcess.
'use strict';
const { spawn } = require('node:child_process');
const dc = require('node:diagnostics_channel');

const events = [];
let published = null;
const listener = (message) => {
  events.push(`keys=${Object.keys(message).join(',')}`);
  published = message.process;
};
dc.subscribe('child_process', listener);
console.log('subscribed:', dc.hasSubscribers('child_process'));

const child = spawn('/bin/sh', ['-c', 'exit 0'], { stdio: 'ignore' });
console.log('at spawn:', events.join(' | '));
console.log('identity:', published === child, 'pid:', typeof published.pid, published.pid === child.pid);

child.on('exit', () => {
  dc.unsubscribe('child_process', listener);
  const before = events.length;
  const quiet = spawn('/bin/sh', ['-c', 'exit 0'], { stdio: 'ignore' });
  quiet.on('exit', () => {
    console.log('after unsubscribe:', events.length === before);
    console.log('done');
  });
});
