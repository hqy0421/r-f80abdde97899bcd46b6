import { entriesFor } from '../airlog/receipts.ts';
import type { Entry } from '../airlog/receipts.ts';
import { effectiveWindow } from './handoff.ts';
import type { HandoffMap } from './handoff.ts';
import { laneFor } from '../rundown/compile.ts';
import type { Version } from '../rundown/compile.ts';
import type { Window } from '../schedule/model.ts';

export function union(windows: Window[]): Window[] {
  const ordered = windows.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const merged: Window[] = [];
  for (const part of ordered) {
    const last = merged.at(-1);
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end);
    else merged.push({ start: part.start, end: part.end });
  }
  return merged;
}

export function compare(version: Version, region: string, log: Entry[], through = Infinity, handoffs: HandoffMap = {}) {
  const lane = laneFor(version, region);
  const entries = entriesFor(log, version.id, region, through);
  const rows = lane.segments.map(segment => {
    const receipts = entries.filter(entry => entry.segment === segment.id);
    // 主源只在切换前、备源只在切换后作证；跨出当班区间的观察不并入证据。
    const effective = receipts.flatMap(entry => {
      const window = effectiveWindow(handoffs, region, entry.source, entry);
      return window ? [window] : [];
    });
    const actual = union(effective);
    const covered = actual.map(window => ({
      start: Math.max(window.start, segment.start),
      end: Math.min(window.end, segment.end)
    })).filter(window => window.start < window.end);
    const missing: Window[] = [];
    let cursor = segment.start;
    for (const part of covered) {
      if (cursor < part.start) missing.push({ start: cursor, end: part.start });
      cursor = part.end;
    }
    if (cursor < segment.end) missing.push({ start: cursor, end: segment.end });
    const outside = actual.flatMap(window => [
      { start: window.start, end: Math.min(window.end, segment.start) },
      { start: Math.max(window.start, segment.end), end: window.end }
    ].filter(part => part.start < part.end));
    // 越过供播边界的观察仍可查询，但不能替另一来源填缺播。
    const idleParts: Window[] = [];
    for (const entry of receipts) {
      const effective = effectiveWindow(handoffs, region, entry.source, entry);
      if (!effective) {
        idleParts.push({ start: entry.start, end: entry.end });
        continue;
      }
      if (entry.start < effective.start) idleParts.push({ start: entry.start, end: effective.start });
      if (effective.end < entry.end) idleParts.push({ start: effective.end, end: entry.end });
    }
    const idle = union(idleParts).map(window => ({
      start: Math.max(window.start, segment.start),
      end: Math.min(window.end, segment.end)
    })).filter(window => window.start < window.end);
    return {
      segment, receipts, covered, missing, outside, idle,
      status: covered.length === 0 ? 'missing' : missing.length ? 'partial' : 'covered'
    };
  });
  return { rows, interrupted: lane.interrupted, handoff: handoffs[region] ?? null,
    unmatched: entries.filter(entry => entry.segment === null) };
}
