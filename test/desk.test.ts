import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDesk } from '../src/desk/server.ts';
import { localStart } from '../src/schedule/model.ts';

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

test('strict local times distinguish ambiguous and nonexistent times', () => {
  assert.throws(() => localStart('2026-11-01', '01:30', 'America/Chicago'), /重复/);
  assert.throws(() => localStart('2026-03-08', '02:30', 'America/Chicago'), /不存在/);
  assert.throws(() => localStart('2026-02-30', '08:00', 'UTC'), /无效/);
  assert.equal(localStart('2026-11-01', '21:20', 'Asia/Shanghai'), stamp('13:20'));
});

test('served controls, regional compilation, chronological conflicts, and frozen publishing', async t => {
  const { base, api, close } = await start();
  t.after(close);
  const page = await (await fetch(base)).text();
  assert.match(page, /id="publish"/);
  assert.match(page, /id="receipt"/);
  const script = await (await fetch(base + '/desk.js')).text();
  assert.match(script, /\/api\/replay/);

  const initial = await api('desk');
  const harbor = initial.lanes.find(({ region }: { region: string }) => region === 'harbor');
  assert.equal(harbor.segments.find(({ id }: { id: string }) => id === 'slot:local').start, stamp('13:20'));
  assert.ok(!harbor.segments.some(({ id }: { id: string }) => id === 'slot:field'));
  const crossMidnight = harbor.segments.find(({ id }: { id: string }) => id === 'slot:night');
  assert.equal(crossMidnight.start, stamp('15:45'));
  assert.equal(crossMidnight.end, stamp('16:15'));
  const newSlot = { id: 'localfollow', title: '下班前简报', date: '2026-11-02',
    time: '00:10', minutes: 20, region: 'harbor' };
  const blocked = await api('slot', newSlot);
  assert.deepEqual(blocked.conflicts, [{ region: 'harbor', left: 'slot:night', right: 'slot:localfollow' }]);
  await api('publish', {}, 400);
  await api('slot', { ...newSlot, time: '00:15' });
  assert.equal((await api('publish', {})).id, 'v2');
  assert.ok(!(await api('replay?version=v1')).rows.some((row: { segment: { id: string } }) => row.segment.id === 'slot:localfollow'));
});

test('regional announcement leaves historical receipts, evidence union and replay cutoffs intact', async t => {
  const { api, close } = await start();
  t.after(close);
  const original = { version: 'v1', region: 'harbor', segment: 'slot:local', delay: 0, trim: 0 };
  assert.equal((await api('simulate', original)).sequence, 1);
  assert.equal((await api('simulate', original)).sequence, 1);

  const emergency = { id: 'tide', title: '合成潮汐公告', region: 'harbor',
    start: stamp('13:25'), end: stamp('13:31'), publish: true };
  const revised = await api('notice', emergency);
  assert.equal(revised.id, 'v2');
  const harbor = await api('replay?version=v2&region=harbor');
  assert.deepEqual(harbor.interrupted.map(({ start, end, slotId }: { start: number; end: number; slotId: string }) =>
    [start, end, slotId]), [[stamp('13:25'), stamp('13:31'), 'local']]);
  assert.equal(harbor.rows.find((row: { segment: { id: string } }) => row.segment.id === 'slot:local:before').status, 'missing');
  assert.equal((await api('replay?version=v2&region=atlas')).interrupted.length, 0);
  assert.equal((await api('replay?version=v1&region=harbor')).rows[1].status, 'covered');

  const partial = { version: 'v2', region: 'harbor', segment: 'slot:local:after', source: '测试记录器' };
  await api('receipt', { ...partial, id: 'p1', start: stamp('13:30'), end: stamp('13:41') });
  await api('receipt', { ...partial, id: 'p2', start: stamp('13:38'), end: stamp('13:50') });
  await api('receipt', { ...partial, id: 'p2', start: stamp('13:38'), end: stamp('13:51') }, 400);
  await api('receipt', { ...partial, id: 'p3', region: 'atlas', start: stamp('13:38'), end: stamp('13:50') }, 400);
  const row = (await api('replay?version=v2&region=harbor')).rows.find((item: { segment: { id: string } }) => item.segment.id === partial.segment);
  assert.deepEqual(row.covered, [{ start: stamp('13:31'), end: stamp('13:50') }]);
  assert.deepEqual(row.outside, [{ start: stamp('13:30'), end: stamp('13:31') }]);
  assert.deepEqual(row.missing, [{ start: stamp('13:50'), end: stamp('13:55') }]);
  assert.equal(row.receipts.length, 2);
  const cut = await api('replay?version=v2&region=harbor&through=1');
  assert.equal(cut.rows.find((item: { segment: { id: string } }) => item.segment.id === partial.segment).status, 'missing');
});

test('failed makeup is atomic and original evidence survives publication and restart', async () => {
  const path = mkdtempSync(join(tmpdir(), 'aircue-test-'));
  const state = join(path, 'state.json');
  try {
    const first = await start(state);
    let expected;
    try {
      const { api } = first;
      const origin = { version: 'v1', region: 'harbor', segment: 'slot:local' };
      await api('simulate', { ...origin, delay: 0, trim: 5 });
      const makeup = { ...origin, date: '2026-11-01' };
      await api('makeup', { ...makeup, time: '21:55' }, 400);
      assert.equal((await api('desk')).versions.length, 1);
      assert.ok(!(await api('desk')).draft.slots.some((slot: { makeupOf?: object }) => slot.makeupOf));
      const issued = await api('makeup', { ...makeup, time: '22:45' });
      assert.equal(issued.id, 'v2');
      await api('makeup', { ...makeup, time: '23:00' }, 400);
      expected = await api('replay?version=v1&region=harbor');
      assert.equal(expected.rows[1].status, 'partial');
    } finally {
      await first.close();
    }
    const second = await start(state);
    try {
      assert.deepEqual(await second.api('replay?version=v1&region=harbor'), expected);
      const playback = await second.api('replay?version=v2&region=harbor');
      const planned = playback.rows.find((row: { segment: { kind: string } }) => row.segment.kind === 'makeup');
      assert.deepEqual(planned.segment.makeupOf, { version: 'v1', segment: 'slot:local' });
      assert.equal(planned.status, 'missing');
    } finally {
      await second.close();
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
