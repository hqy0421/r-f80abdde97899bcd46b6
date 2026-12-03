import { laneFor, versionFor } from '../rundown/compile.ts';
import type { Version } from '../rundown/compile.ts';
import { requireFact } from '../schedule/model.ts';
import type { Window } from '../schedule/model.ts';

export type Receipt = Window & {
  id: string; version: string; region: string; segment: string | null; source: string;
};
export type Entry = Receipt & { sequence: number };

export function record(versions: Version[], entries: Entry[], receipt: Receipt) {
  requireFact(typeof receipt.id === 'string' && receipt.id.trim().length > 0, '缺少凭证编号');
  requireFact(typeof receipt.source === 'string' && receipt.source.trim().length > 0, '缺少凭证来源');
  requireFact(Number.isSafeInteger(receipt.start) && Number.isSafeInteger(receipt.end) &&
    receipt.start >= 0 && receipt.end <= 8640000000000000 && receipt.start < receipt.end, '实播时间须为有效区间');
  const lane = laneFor(versionFor(versions, receipt.version), receipt.region);
  requireFact(receipt.segment === null || lane.segments.some(s => s.id === receipt.segment), '该区域版本中找不到凭证对应切片');
  const prior = entries.find(e => e.id === receipt.id);
  if (prior) {
    requireFact(prior.version === receipt.version && prior.region === receipt.region && prior.segment === receipt.segment &&
      prior.start === receipt.start && prior.end === receipt.end && prior.source === receipt.source, '凭证编号已用于不同实播记录');
    return prior;
  }
  const entry = { ...receipt, sequence: (entries.at(-1)?.sequence ?? 0) + 1 };
  entries.push(entry);
  return entry;
}

export function entriesFor(entries: Entry[], version: string, region: string, through = Infinity) {
  return entries.filter(e => e.version === version && e.region === region && e.sequence <= through);
}
