import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

let checked = 0;
for (const directory of ['src', 'scripts', 'test']) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:ts|mjs|js)$/.test(entry.name)) continue;
    const result = spawnSync(process.execPath, ['--check', entry.parentPath + '/' + entry.name], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
    checked++;
  }
}
console.log('Syntax checked ' + checked + ' files.');
