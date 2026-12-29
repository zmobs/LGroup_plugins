import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

function canonical(value) {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonical(value[key]);
    }
    return sorted;
  }
  return value;
}

export function serializeSnapshot(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

export function assertMatchesSnapshot(
  value,
  snapshotTarget,
  options = {},
) {
  const snapshotFile =
    snapshotTarget instanceof URL ? fileURLToPath(snapshotTarget) : snapshotTarget;
  const expected = serializeSnapshot(value);
  const update =
    options.update ?? process.env.UPDATE_SNAPSHOTS === '1';
  if (update || !existsSync(snapshotFile)) {
    if (!update) {
      throw new Error(
        `快照文件不存在：${snapshotFile}；运行 UPDATE_SNAPSHOTS=1 生成`,
      );
    }
    mkdirSync(dirname(snapshotFile), { recursive: true });
    writeFileSync(snapshotFile, expected, 'utf8');
    return;
  }
  const actual = readFileSync(snapshotFile, 'utf8');
  if (actual !== expected) {
    throw new Error(
      `快照不匹配：${snapshotFile}\n` +
        '如需更新快照，请运行 UPDATE_SNAPSHOTS=1 node --test tests',
    );
  }
}
