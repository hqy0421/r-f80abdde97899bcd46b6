import { overlaps, regionFor, requireFact, slotWindow } from '../schedule/model.ts';
import type { Announcement, Draft, Slot, Station, Window } from '../schedule/model.ts';

export type Segment = Window & {
  id: string; region: string; title: string;
  kind: 'show' | 'announcement' | 'makeup';
  slotId: string;
  makeupOf?: Slot['makeupOf'];
};
export type Interruption = Window & { announcementId: string; slotId: string; title: string };
export type Conflict = { region: string; left: string; right: string };
export type Lane = { region: string; segments: Segment[]; interrupted: Interruption[] };
export type Compilation = { lanes: Lane[]; conflicts: Conflict[] };
export type Version = Compilation & { id: string; issuedAt: string };

function insertAnnouncement(lane: Lane, notice: Announcement) {
  lane.segments = lane.segments.flatMap(part => {
    if (!overlaps(notice, part)) return [part];
    const start = Math.max(notice.start, part.start);
    const end = Math.min(notice.end, part.end);
    lane.interrupted.push({ start, end, announcementId: notice.id, slotId: part.slotId, title: part.title });
    const remainder: Segment[] = [];
    if (part.start < start) remainder.push({ ...part, end: start, id: part.id + ':before' });
    if (end < part.end) remainder.push({ ...part, start: end, id: part.id + ':after' });
    return remainder;
  });
  lane.segments.push({
    id: 'notice:' + notice.id, slotId: notice.id, title: notice.title, region: lane.region,
    kind: 'announcement', start: notice.start, end: notice.end
  });
}

export function compile(station: Station, draft: Draft): Compilation {
  const conflicts: Conflict[] = [];
  const lanes = station.regions.map(({ id: region }) => {
    const regional = draft.slots.filter(slot => slot.region === region);
    const replaced = new Set(regional.map(slot => slot.replaces));
    const selected = draft.slots.filter(slot => slot.region === '*' && !replaced.has(slot.id)).concat(regional);
    const segments: Segment[] = selected.map(slot => ({
      ...slotWindow(station, slot), id: 'slot:' + slot.id, region, title: slot.title,
      kind: slot.makeupOf ? 'makeup' : 'show', slotId: slot.id, makeupOf: slot.makeupOf
    })).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    for (let j = 0; j < segments.length; j++) {
      for (let k = j + 1; k < segments.length && segments[k].start < segments[j].end; k++) {
        conflicts.push({ region, left: segments[j].id, right: segments[k].id });
      }
    }
    const lane: Lane = { region, segments, interrupted: [] };
    const notices = draft.announcements.filter(notice => notice.region === '*' || notice.region === region)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    const applied: Announcement[] = [];
    for (const notice of notices) {
      const intersection = applied.filter(previous => overlaps(previous, notice));
      if (intersection.length) {
        for (const previous of intersection) conflicts.push({ region, left: 'notice:' + previous.id, right: 'notice:' + notice.id });
      } else {
        insertAnnouncement(lane, notice);
        applied.push(notice);
      }
    }
    lane.segments.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    return lane;
  });
  return { lanes, conflicts };
}

export function activateNotice(station: Station, draft: Draft, notice: Announcement) {
  if (notice.region !== '*') regionFor(station, notice.region);
  requireFact(typeof notice.id === 'string' && /^[a-zA-Z0-9_-]{1,50}$/.test(notice.id), '请填写有效公告编号');
  requireFact(typeof notice.title === 'string' && notice.title.trim(), '请填写公告名称');
  requireFact(Number.isSafeInteger(notice.start) && Number.isSafeInteger(notice.end) &&
    notice.start >= 0 && notice.end <= 8640000000000000 && notice.start % 60000 === 0 && notice.end % 60000 === 0 &&
    notice.end > notice.start && notice.end - notice.start <= 3600000, '公告须为一小时内、对齐整分钟的 UTC 区间');
  requireFact(!draft.announcements.some(previous => previous.id === notice.id), '公告编号已存在');
  draft.announcements.push(notice);
}

export function publish(station: Station, draft: Draft, versions: Version[], now: string) {
  const result = compile(station, draft);
  requireFact(result.conflicts.length === 0, '请先消除节目带中的冲突');
  const version = { ...result, id: 'v' + (versions.length + 1), issuedAt: now };
  versions.push(version);
  return version;
}

export function versionFor(versions: Version[], id: string) {
  const version = versions.find(candidate => candidate.id === id);
  requireFact(version, '未知签发版本 ' + id);
  return version;
}

export function laneFor(version: Version, region: string) {
  const lane = version.lanes.find(candidate => candidate.region === region);
  requireFact(lane, '版本中没有该区域');
  return lane;
}
