// Node reads `options.env || process.env`: a falsy env inherits the
// parent's environment, exactly as an absent option does. The destructured
// `{ shell, env }` shape is the terminal-size fallback's.
import { execFileSync } from 'node:child_process';

const exec = (command: string, args: string[], { shell, env }: any = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 500,
    shell,
    env,
  }).trim();

process.env.SC_MARK = 'parent';
console.log(exec('sh', ['-c', 'echo $SC_MARK']));
for (const value of [false, 0, '', null, undefined]) {
  console.log(exec('sh', ['-c', 'echo ${SC_MARK-none}'], { env: value }));
}
console.log(exec('sh', ['-c', 'echo $FOO'], { env: { FOO: 'child' } }));
