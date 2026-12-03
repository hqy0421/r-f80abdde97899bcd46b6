import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { record } from '../airlog/receipts.ts';
import { clearHandoff, saveHandoff } from '../reconcile/handoff.ts';
import { replay, scheduleMakeup, simulate } from '../replay/session.ts';
import { activateNotice, compile, publish } from '../rundown/compile.ts';
import { sampleDay, station } from '../schedule/fixture.ts';
import { DomainError, requireFact, upsertSlot } from '../schedule/model.ts';
import { createStore } from './store.ts';

const assets = {
  '/': ['index.html', 'text/html'],
  '/desk.js': ['desk.js', 'text/javascript'],
  '/desk.css': ['desk.css', 'text/css']
} as const;

function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= 32768) chunks.push(chunk);
  }
  requireFact(bytes <= 32768, '提交内容超过 32 KiB');
  try {
    const incoming: unknown = JSON.parse(Buffer.concat(chunks).toString());
    if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) return incoming as Record<string, unknown>;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new DomainError('请提交 JSON 对象');
}

function string(value: unknown) {
  requireFact(typeof value === 'string', '缺少文本字段');
  return value;
}

function number(value: unknown) {
  requireFact(typeof value === 'number' && Number.isFinite(value), '缺少有效数字');
  return value;
}

export function createDesk({ file, now = () => new Date().toISOString() }: { file?: string; now?: () => string } = {}) {
  const store = createStore(file, now);
  return createServer(async (req, res) => {
    try {
      const { pathname: path, searchParams: query } = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET') {
        if (Object.hasOwn(assets, path)) {
          const [name, type] = assets[path as keyof typeof assets];
          res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
          res.end(readFileSync(new URL('./public/' + name, import.meta.url)));
          return;
        }
        const { draft, versions, entries, handoffs } = store.read();
        const sequence = entries.at(-1)?.sequence ?? 0;
        if (path === '/api/desk') {
          return reply(res, 200, { station, sampleDay, draft, ...compile(station, draft),
            versions: versions.map(({ id, issuedAt }) => ({ id, issuedAt })), sequence, handoffs });
        }
        if (path === '/api/replay') {
          const throughParam = query.get('through');
          requireFact(throughParam === null || /^\d+$/.test(throughParam), '回放截点须为非负整数');
          const through = throughParam === null ? sequence : Number(throughParam);
          return reply(res, 200, replay(versions, entries, query.get('version') ?? versions.at(-1)!.id,
            query.get('region') ?? station.regions[0].id, through, handoffs));
        }
      }
      if (req.method === 'POST' && ['/api/slot', '/api/notice', '/api/publish', '/api/receipt',
        '/api/simulate', '/api/makeup', '/api/handoff'].includes(path)) {
        const body = await readBody(req);
        const result = store.update(({ draft, versions, entries, handoffs }, time) => {
          switch (path) {
            case '/api/slot': {
              const id = string(body.id);
              const original = draft.slots.find(slot => slot.id === id);
              requireFact(!original?.makeupOf, '已生成的补播档不能在节目编辑器覆盖');
              upsertSlot(station, draft, { id, title: string(body.title), region: string(body.region),
                date: string(body.date), time: string(body.time), minutes: number(body.minutes),
                replaces: body.replaces ? string(body.replaces) : undefined });
              return compile(station, draft);
            }
            case '/api/notice': {
              const id = string(body.id);
              activateNotice(station, draft, { id, title: string(body.title), region: string(body.region),
                start: number(body.start), end: number(body.end) });
              return body.publish === true ? publish(station, draft, versions, time) : compile(station, draft);
            }
            case '/api/publish':
              return publish(station, draft, versions, time);
            case '/api/receipt':
              return record(versions, entries, { id: string(body.id), source: string(body.source),
                version: string(body.version), region: string(body.region),
                segment: body.segment === null ? null : string(body.segment), start: number(body.start), end: number(body.end) });
            case '/api/simulate':
              return simulate(versions, entries, string(body.version), string(body.region), string(body.segment),
                number(body.delay), number(body.trim));
            case '/api/makeup':
              return scheduleMakeup(station, draft, versions, entries, {
                version: string(body.version), region: string(body.region), segment: string(body.segment),
                date: string(body.date), time: string(body.time)
              }, time, handoffs);
            case '/api/handoff': {
              const target = string(body.region);
              if (body.clear === true) {
                clearHandoff(station, handoffs, target);
                return { region: target, handoff: null };
              }
              saveHandoff(station, handoffs, {
                region: target, at: number(body.at),
                primary: string(body.primary), backup: string(body.backup)
              });
              return { region: target, handoff: handoffs[target] };
            }
          }
        });
        return reply(res, 200, result);
      }
      return reply(res, 404, { error: '找不到该入口' });
    } catch (error) {
      if (error instanceof DomainError) return reply(res, 400, { error: error.message });
      console.error(error);
      return reply(res, 500, { error: '服务操作失败' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4170);
  createDesk({ file: process.env.AIRCUE_STATE ?? '.aircue.json' }).listen(port, '127.0.0.1', () => {
    console.log('AirCue · http://127.0.0.1:' + port);
  });
}
