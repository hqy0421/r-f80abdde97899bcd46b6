import { entriesFor } from '../airlog/receipts.ts';
import type { Entry } from '../airlog/receipts.ts';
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

export function compare(version: Version, region: string, log: Entry[], through = Infinity) {
  const lane = laneFor(version, region);
  const entries = entriesFor(log, version.id, region, through);
  const rows = lane.segments.map(segment => {
    const receipts = entries.filter(entry => entry.segment === segment.id);
    const actual = union(receipts);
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
    return {
      segment, receipts, covered, missing, outside,
      status: covered.length === 0 ? 'missing' : missing.length ? 'partial' : 'covered'
    };
  });
  return { rows, interrupted: lane.interrupted, unmatched: entries.filter(entry => entry.segment === null) };
}
