// terminal-size 4.0.1 (the published package, no dependencies) compiles from
// its own JavaScript: process streams, tty.WriteStream over /dev/tty, and
// the child-process fallbacks. The environment-variable branch is
// deterministic here; the terminal branches are exercised by the pty
// harness test.
import terminalSize from 'terminal-size';

process.env.COLUMNS = '100';
process.env.LINES = '40';
console.log(JSON.stringify(terminalSize()));

process.env.COLUMNS = '132';
process.env.LINES = '43';
console.log(terminalSize()?.columns, terminalSize()?.rows);

delete process.env.COLUMNS;
delete process.env.LINES;
const size = terminalSize();
console.log(size === undefined ? 'none' : typeof size.columns, size === undefined ? 'none' : typeof size.rows);
