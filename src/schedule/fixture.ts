import type { Draft, Station } from './model.ts';

export const station: Station = {
  networkZone: 'UTC',
  regions: [
    { id: 'harbor', label: '港音台', zone: 'Asia/Shanghai' },
    { id: 'atlas', label: '山城台', zone: 'Europe/London' },
    { id: 'prairie', label: '平原台', zone: 'America/Chicago' }
  ]
};

export const sampleDay = '2026-11-01';

export function sampleDraft(): Draft {
  return { slots: [
    { id: 'brief', title: '清晨提要', date: sampleDay, time: '13:00', minutes: 20, region: '*' },
    { id: 'field', title: '田野来信', date: sampleDay, time: '13:20', minutes: 35, region: '*' },
    { id: 'local', title: '港口值班连线', date: sampleDay, time: '21:20', minutes: 35, region: 'harbor', replaces: 'field' },
    { id: 'studio', title: '声音访谈', date: sampleDay, time: '13:55', minutes: 35, region: '*' },
    { id: 'night', title: '港音台夜读', date: sampleDay, time: '23:45', minutes: 30, region: 'harbor' }
  ], announcements: [] };
}
