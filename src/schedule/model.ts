export type Region = { id: string; label: string; zone: string };
export type Station = { regions: Region[]; networkZone: string };
export type Slot = {
  id: string; title: string; date: string; time: string; minutes: number;
  region: string; replaces?: string; makeupOf?: { version: string; segment: string };
};
export type Announcement = {
  id: string; title: string; region: string; start: number; end: number;
};
export type Draft = { slots: Slot[]; announcements: Announcement[] };
export type Window = { start: number; end: number };

export class DomainError extends Error {}

export function requireFact(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DomainError(message);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function clock(zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

function parts(epoch: number, zone: string) {
  return Object.fromEntries(clock(zone).formatToParts(epoch).map(part => [part.type, part.value]));
}

export function localStart(date: string, time: string, zone: string) {
  requireFact(/^\d{4}-\d\d-\d\d$/.test(date) && /^\d\d:\d\d$/.test(time), '使用 YYYY-MM-DD 和 HH:mm');
  const nominal = Date.parse(date + 'T' + time + ':00Z');
  requireFact(Number.isFinite(nominal) && new Date(nominal).toISOString().slice(0, 16) === date + 'T' + time, '无效的运营日期或时刻');
  // Sample both sides of transitions, then verify each possible UTC instant.
  const offsets = new Set<number>();
  for (const delta of [-86400000, 0, 86400000]) {
    const epoch = nominal + delta;
    const p = parts(epoch, zone);
    offsets.add(Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':00Z') - epoch);
  }
  const hits = [...offsets].map(offset => nominal - offset).filter(epoch => {
    const p = parts(epoch, zone);
    return p.year + '-' + p.month + '-' + p.day === date && p.hour + ':' + p.minute === time;
  });
  requireFact(hits.length === 1, hits.length ? '该本地时刻重复出现，请选其他时刻' : '该本地时刻不存在');
  return hits[0];
}

export function regionFor(station: Station, id: string) {
  const region = station.regions.find(item => item.id === id);
  requireFact(region, '未知区域 ' + id);
  return region;
}

export function slotWindow(station: Station, slot: Slot): Window {
  const zone = slot.region === '*' ? station.networkZone : regionFor(station, slot.region).zone;
  requireFact(Number.isInteger(slot.minutes) && slot.minutes >= 1 && slot.minutes <= 360, '节目时长须为 1–360 分钟');
  const start = localStart(slot.date, slot.time, zone);
  return { start, end: start + slot.minutes * 60000 };
}

export function upsertSlot(station: Station, draft: Draft, slot: Slot) {
  requireFact(typeof slot.id === 'string' && /^[a-zA-Z0-9_-]{1,50}$/.test(slot.id), '请填写有效节目编号');
  requireFact(typeof slot.title === 'string' && slot.title.trim(), '请填写节目名称');
  slotWindow(station, slot);
  if (slot.replaces) {
    requireFact(slot.region !== '*' && draft.slots.some(other => other.id === slot.replaces && other.region === '*'), '区域档须替换已存在的联播节目');
  }
  requireFact(!draft.slots.some(other => other.replaces === slot.id) || slot.region === '*', '仍有区域档引用此联播节目');
  draft.slots = [...draft.slots.filter(other => other.id !== slot.id), slot];
}

export function overlaps(a: Window, b: Window) {
  return a.start < b.end && b.start < a.end;
}
