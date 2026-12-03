import { regionFor } from '../schedule/model.ts';
import { requireFact } from '../schedule/model.ts';
import type { Station, Window } from '../schedule/model.ts';

// 一个区域的供播安排：主源在切换前供播，备源在切换点（含）之后供播。
// 区间沿用全系统的左闭右开约定。
export type Handoff = { at: number; primary: string; backup: string };
export type HandoffMap = Record<string, Handoff>;

// 凭证时间窗允许的边界，与 receipts 的数值范围一致，用来表示「更早/更晚的所有时间」。
const EPOCH_MIN = 0;
const EPOCH_MAX = 8640000000000000;

export function saveHandoff(station: Station, handoffs: HandoffMap, patch: Handoff & { region: string }) {
  regionFor(station, patch.region);
  requireFact(Number.isSafeInteger(patch.at) && patch.at > EPOCH_MIN && patch.at < EPOCH_MAX, '切换时刻须为有效的 UTC 毫秒');
  requireFact(typeof patch.primary === 'string' && patch.primary.trim().length > 0, '缺少主信号来源名称');
  requireFact(typeof patch.backup === 'string' && patch.backup.trim().length > 0, '缺少备用信号来源名称');
  requireFact(patch.primary !== patch.backup, '主备来源不能同名');
  handoffs[patch.region] = { at: patch.at, primary: patch.primary.trim(), backup: patch.backup.trim() };
}

export function clearHandoff(station: Station, handoffs: HandoffMap, region: string) {
  regionFor(station, region);
  delete handoffs[region];
}

// 返回该来源在本区当班的供播时间窗；未参与本区切换的来源返回 null（全时有效）。
export function dutyFor(handoffs: HandoffMap, region: string, source: string): Window | null {
  const handoff = handoffs[region];
  if (!handoff) return null;
  if (source === handoff.primary) return { start: EPOCH_MIN, end: handoff.at };
  if (source === handoff.backup) return { start: handoff.at, end: EPOCH_MAX };
  return null;
}

// 凭证观察中真正具有证据效力的部分（与当班区间求交）。
export function effectiveWindow(handoffs: HandoffMap, region: string, source: string, observed: Window): Window | null {
  const duty = dutyFor(handoffs, region, source);
  if (!duty) return { start: observed.start, end: observed.end };
  const start = Math.max(observed.start, duty.start);
  const end = Math.min(observed.end, duty.end);
  return start < end ? { start, end } : null;
}
