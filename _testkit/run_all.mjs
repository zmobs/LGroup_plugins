import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function collectTests(directory) {
  const results = [];
  if (!existsSync(directory)) {
    return results;
  }
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectTests(full));
    } else if (entry.endsWith('.test.mjs')) {
      results.push(full);
    }
  }
  return results;
}

const pluginDirs = readdirSync(root)
  .map((name) => join(root, name))
  .filter((full) => {
    try {
      return (
        statSync(full).isDirectory() &&
        existsSync(join(full, 'manifest.json'))
      );
    } catch {
      return false;
    }
  })
  .sort();

const files = [];
for (const pluginDir of pluginDirs) {
  const tests = collectTests(join(pluginDir, 'tests'));
  if (tests.length) {
    console.log(
      `== ${pluginDir.split(/[\\/]/).pop()}: ${tests.length} 个测试文件`,
    );
    files.push(...tests);
  }
}

if (!files.length) {
  console.log('没有插件包含 tests/*.test.mjs，跳过');
  process.exit(0);
}

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
