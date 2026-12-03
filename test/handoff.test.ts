import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDesk } from '../src/desk/server.ts';

const stamp = (time: string) => Date.parse('2026-11-01T' + time + ':00Z');

async function start(file?: string) {
  const server = createDesk({ file, now: () => '2026-11-01T12:00:00.000Z' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  return {
    base,
    async api(path: string, body?: object, status = 200) {
      const response = await fetch(base + '/api/' + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : undefined);
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

const PRIMARY = 'atlas-main';
const BACKUP = 'atlas-backup';

test('handoff scopes primary and backup evidence to their duty windows', async t => {
  const { api, close } = await start();
  t.after(close);
  const region = 'atlas';
  const segment = 'slot:field'; // 田野来信 13:20–13:55 UTC，联播切片
  const cut = stamp('13:35');

  // 两台设备各补来一份跨过切换点的完整日志（13:20–13:55）。
  const receipt = (id: string, source: string) => ({
    id, source, version: 'v1', region, segment, start: stamp('13:20'), end: stamp('13:55')
  });
  await api('receipt', receipt('main-log', PRIMARY));
  await api('receipt', receipt('backup-log', BACKUP));

  // 未指定切换前，两份日志都全时作证：完整覆盖。
  const before = await api('replay?version=v1&region=atlas');
  assert.equal(before.handoff, null);
  const fullRow = before.rows.find((row: { segment: { id: string } }) => row.segment.id === segment);
  assert.equal(fullRow.status, 'covered');
  assert.deepEqual(fullRow.covered, [{ start: stamp('13:20'), end: stamp('13:55') }]);
  assert.deepEqual(fullRow.idle, []);

  const saved = await api('handoff', { region, at: cut, primary: PRIMARY, backup: BACKUP });
  assert.deepEqual(saved.handoff, { at: cut, primary: PRIMARY, backup: BACKUP });

  const after = await api('replay?version=v1&region=atlas');
  assert.deepEqual(after.handoff, { at: cut, primary: PRIMARY, backup: BACKUP });
  const row = after.rows.find((item: { segment: { id: string } }) => item.segment.id === segment);

  // 主源只证明切换前、备源只证明切换后；并集仍覆盖整个切片。
  assert.equal(row.status, 'covered');
  assert.deepEqual(row.covered, [{ start: stamp('13:20'), end: stamp('13:55') }]);
  // 两份原始凭证原样保留，换源没有改写任何记录。
  assert.equal(row.receipts.length, 2);
  assert.deepEqual(row.receipts.map((r: { source: string; start: number; end: number }) =>
    [r.source, r.start, r.end]).sort(),
    [[PRIMARY, stamp('13:20'), stamp('13:55')], [BACKUP, stamp('13:20'), stamp('13:55')]].sort());
  // 越过边界的部分仍可查（越界观察），但不计入证据；两段在切换点相接，合并为连续区间。
  assert.deepEqual(row.idle, [{ start: stamp('13:20'), end: stamp('13:55') }]);
});

test('cross-boundary observations cannot fill the other source missing airtime', async t => {
  const { api, close } = await start();
  t.after(close);
  const region = 'atlas';
  const segment = 'slot:field';
  const cut = stamp('13:35');

  // 只有主源一份跨边界日志，备源始终没有凭证。
  await api('receipt', {
    id: 'main-only', source: PRIMARY, version: 'v1', region, segment,
    start: stamp('13:20'), end: stamp('13:55')
  });
  await api('handoff', { region, at: cut, primary: PRIMARY, backup: BACKUP });

  const row = (await api('replay?version=v1&region=atlas'))
    .rows.find((item: { segment: { id: string } }) => item.segment.id === segment);
  // 主源切换后的观察不能替备源填缺播。
  assert.equal(row.status, 'partial');
  assert.deepEqual(row.covered, [{ start: stamp('13:20'), end: stamp('13:35') }]);
  assert.deepEqual(row.missing, [{ start: stamp('13:35'), end: stamp('13:55') }]);
  assert.deepEqual(row.idle, [{ start: stamp('13:35'), end: stamp('13:55') }]);

  // 备源补齐切换后的日志后转为完整。
  await api('receipt', {
    id: 'backup-late', source: BACKUP, version: 'v1', region, segment,
    start: stamp('13:35'), end: stamp('13:55')
  });
  const fixed = (await api('replay?version=v1&region=atlas'))
    .rows.find((item: { segment: { id: string } }) => item.segment.id === segment);
  assert.equal(fixed.status, 'covered');
  assert.deepEqual(fixed.missing, []);
});

test('handoff is per-region and never rewrites recorded receipts', async t => {
  const { api, close } = await start();
  t.after(close);
  // 山城台配置切换，港音台即使是同档同名节目，也按自己的安排核对（无切换）。
  await api('handoff', { region: 'atlas', at: stamp('13:35'), primary: PRIMARY, backup: BACKUP }, 200);
  const harbor = await api('replay?version=v1&region=harbor');
  assert.equal(harbor.handoff, null);
  const desk = await api('desk');
  assert.ok(desk.handoffs.atlas);
  assert.equal(desk.handoffs.harbor, undefined);

  // 凭证编号冲突重报仍然报错，来源等字段不被切换改写。
  await api('receipt', {
    id: 'r1', source: PRIMARY, version: 'v1', region: 'atlas', segment: 'slot:field',
    start: stamp('13:20'), end: stamp('13:30')
  });
  await api('receipt', {
    id: 'r1', source: BACKUP, version: 'v1', region: 'atlas', segment: 'slot:field',
    start: stamp('13:20'), end: stamp('13:30')
  }, 400);
  const row = (await api('replay?version=v1&region=atlas'))
    .rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:field');
  assert.equal(row.receipts[0].source, PRIMARY);
});

test('handoff validation and clearing restore full-time evidence', async t => {
  const { api, close } = await start();
  t.after(close);
  await api('handoff', { region: 'atlas', at: stamp('13:35'), primary: PRIMARY, backup: PRIMARY }, 400);
  await api('handoff', { region: 'unknown', at: stamp('13:35'), primary: PRIMARY, backup: BACKUP }, 400);
  await api('handoff', { region: 'atlas', at: NaN, primary: PRIMARY, backup: BACKUP }, 400);
  await api('handoff', { region: 'atlas', at: stamp('13:35'), primary: '  ', backup: BACKUP }, 400);

  await api('receipt', {
    id: 'main-log', source: PRIMARY, version: 'v1', region: 'atlas', segment: 'slot:field',
    start: stamp('13:20'), end: stamp('13:55')
  });
  await api('handoff', { region: 'atlas', at: stamp('13:35'), primary: PRIMARY, backup: BACKUP });
  assert.equal((await api('replay?version=v1&region=atlas'))
    .rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:field').status, 'partial');

  const cleared = await api('handoff', { region: 'atlas', clear: true });
  assert.deepEqual(cleared.handoff, null);
  const replayed = await api('replay?version=v1&region=atlas');
  assert.equal(replayed.handoff, null);
  assert.equal(replayed.rows.find((item: { segment: { id: string } }) =>
    item.segment.id === 'slot:field').status, 'covered');
});

test('handoff configuration survives a restart and makeup respects duty windows', async () => {
  const path = mkdtempSync(join(tmpdir(), 'aircue-handoff-'));
  const state = join(path, 'state.json');
  try {
    const first = await start(state);
    try {
      await first.api('handoff', { region: 'atlas', at: stamp('13:35'), primary: PRIMARY, backup: BACKUP });
      // 仅主源覆盖整个切片：切换后缺播，因此可以为该切片安排补播。
      await first.api('receipt', {
        id: 'main-log', source: PRIMARY, version: 'v1', region: 'atlas', segment: 'slot:field',
        start: stamp('13:20'), end: stamp('13:55')
      });
      const row = (await first.api('replay?version=v1&region=atlas'))
        .rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:field');
      assert.equal(row.status, 'partial');
    } finally {
      await first.close();
    }
    const second = await start(state);
    try {
      assert.deepEqual((await second.api('desk')).handoffs.atlas,
        { at: stamp('13:35'), primary: PRIMARY, backup: BACKUP });
      const row = (await second.api('replay?version=v1&region=atlas'))
        .rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:field');
      assert.equal(row.status, 'partial');
      assert.deepEqual(row.missing, [{ start: stamp('13:35'), end: stamp('13:55') }]);
    } finally {
      await second.close();
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
