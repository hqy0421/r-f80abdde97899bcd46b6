import { randomUUID } from 'node:crypto';
import { record } from '../airlog/receipts.ts';
import type { Entry } from '../airlog/receipts.ts';
import { compare } from '../reconcile/compare.ts';
import type { HandoffMap } from '../reconcile/handoff.ts';
import { laneFor, publish, versionFor } from '../rundown/compile.ts';
import type { Version } from '../rundown/compile.ts';
import { requireFact, slotWindow, upsertSlot } from '../schedule/model.ts';
import type { Draft, Slot, Station } from '../schedule/model.ts';

export function simulate(versions: Version[], entries: Entry[], versionId: string, region: string,
  segmentId: string, delay: number, trim: number) {
  const segment = laneFor(versionFor(versions, versionId), region).segments.find(s => s.id === segmentId);
  requireFact(segment, '请选择要模拟的节目切片');
  requireFact(Number.isInteger(delay) && Math.abs(delay) <= 60 &&
    Number.isInteger(trim) && trim >= 0, '模拟偏移须在 ±60 分钟内，缩短量须为非负整数');
  const start = segment.start + delay * 60000;
  return record(versions, entries, {
    id: 'sim:' + [versionId, region, segmentId, delay, trim].join('/'),
    version: versionId, region, segment: segmentId, source: 'simulation', start,
    end: start + segment.end - segment.start - trim * 60000
  });
}

export function replay(versions: Version[], entries: Entry[], versionId: string, region: string,
  through: number, handoffs: HandoffMap = {}) {
  requireFact(Number.isSafeInteger(through) && through >= 0, '回放截点须为非负整数');
  const version = versionFor(versions, versionId);
  return { version: version.id, issuedAt: version.issuedAt, through, ...compare(version, region, entries, through, handoffs) };
}

export function scheduleMakeup(station: Station, draft: Draft, versions: Version[], entries: Entry[],
  selection: { version: string; region: string; segment: string; date: string; time: string }, now: string,
  handoffs: HandoffMap = {}) {
  const origin = versionFor(versions, selection.version);
  const existing = compare(origin, selection.region, entries, Infinity, handoffs)
    .rows.find(row => row.segment.id === selection.segment);
  requireFact(existing && existing.segment.kind === 'show' && existing.missing.length, '请选择仍有缺口的原节目');
  requireFact(!draft.slots.some(slot => slot.region === selection.region &&
    slot.makeupOf?.version === selection.version && slot.makeupOf.segment === selection.segment), '该切片已有补播安排');
  const id = 'mk-' + randomUUID();
  const slot: Slot = {
    id, title: '补播 · ' + existing.segment.title, date: selection.date, time: selection.time,
    minutes: (existing.segment.end - existing.segment.start) / 60000, region: selection.region,
    makeupOf: { version: selection.version, segment: selection.segment }
  };
  requireFact(slotWindow(station, slot).start >= existing.segment.end, '补播须排在原切片结束之后');
  upsertSlot(station, draft, slot);
  const version = publish(station, draft, versions, now);
  requireFact(laneFor(version, selection.region).segments.some(segment =>
    segment.slotId === id && segment.start + slot.minutes * 60000 === segment.end), '补播时段被公告占用');
  return version;
}
