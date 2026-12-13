import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';

type CalendarRow = {
  id: string;
  title: string;
  body: string;
  project_id: string;
  content_version: number;
  status: string;
  editorial_stage: string;
  schedule_mode: string;
  scheduled_at_utc: string | null;
  schedule_timezone: string | null;
  publication_kind: string;
  content_format: string;
  source_type: string | null;
  source_ref: string | null;
  project_name: string;
  thumbnail_path: string | null;
  platforms_csv: string | null;
};

function parseRangeValue(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${field} обязателен`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} должен быть ISO date-time`);
  return date.toISOString();
}

function calendarRows(from: string, to: string): CalendarRow[] {
  return db.prepare(`SELECT
      p.id,p.title,p.body,p.project_id,p.content_version,p.status,p.editorial_stage,p.schedule_mode,
      p.scheduled_at_utc,p.schedule_timezone,p.publication_kind,p.content_format,
      p.source_type,p.source_ref,pr.name AS project_name,
      (SELECT m.relative_path FROM media m WHERE m.post_id=p.id
        ORDER BY m.sort_order,m.created_at,m.id LIMIT 1) AS thumbnail_path,
      (SELECT GROUP_CONCAT(DISTINCT a.platform)
        FROM post_targets pt JOIN social_accounts a ON a.id=pt.account_id
        WHERE pt.post_id=p.id AND pt.enabled=1) AS platforms_csv
    FROM posts p JOIN projects pr ON pr.id=p.project_id
    WHERE p.editorial_stage NOT IN ('ARCHIVED','TRASHED')
      AND p.scheduled_at_utc IS NOT NULL
      AND p.scheduled_at_utc >= ? AND p.scheduled_at_utc < ?
    ORDER BY p.scheduled_at_utc,p.created_at,p.id
    LIMIT 5000`).all(from, to) as CalendarRow[];
}

// A proposal never supplies scheduled_at_utc, including in the API response.
const proposals = `SELECT p.*,json_extract(e.data_json,'$.at') AS proposed_at_utc
  FROM publication_events e JOIN posts p ON p.id=e.post_id
  JOIN agent_draft_ownership o ON o.post_id=p.id
  WHERE e.event_type='editorial_time_proposed' AND p.source_type='agent-api'
    AND p.schedule_mode='MANUAL' AND p.scheduled_at_utc IS NULL
    AND p.status='DRAFT' AND p.editorial_stage='DRAFT'
    AND CASE WHEN json_valid(e.data_json) THEN
      json_extract(e.data_json,'$.version')=p.content_version AND
      strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(e.data_json,'$.at'))=json_extract(e.data_json,'$.at')
    ELSE 0 END`;

export function proposalTime(postId:string):string|null{
  const row=db.prepare('SELECT proposed_at_utc FROM ('+proposals+') WHERE id=?').get(postId) as {proposed_at_utc:string}|undefined;
  return row?.proposed_at_utc??null;
}

function proposalRows(from:string,to:string){
  return (db.prepare(`WITH proposed AS (${proposals})
    SELECT p.id,p.title,p.body,p.project_id,p.content_version,p.status,p.editorial_stage,p.schedule_mode,
      p.scheduled_at_utc,p.schedule_timezone,p.proposed_at_utc,p.publication_kind,p.content_format,
      p.source_type,p.source_ref,pr.name AS project_name,
      (SELECT m.relative_path FROM media m WHERE m.post_id=p.id AND m.mime_type LIKE 'image/%'
        ORDER BY m.sort_order,m.created_at,m.id LIMIT 1) AS thumbnail_path,
      (SELECT GROUP_CONCAT(DISTINCT a.platform)
        FROM post_targets pt JOIN social_accounts a ON a.id=pt.account_id
        WHERE pt.post_id=p.id AND pt.enabled=1) AS platforms_csv
    FROM proposed p JOIN projects pr ON pr.id=p.project_id
    WHERE p.proposed_at_utc >= ? AND p.proposed_at_utc < ?
    ORDER BY p.proposed_at_utc,p.id LIMIT 5000`).all(from,to) as CalendarRow[]).map(calendarView);
}

function queueRows(): CalendarRow[] {
  return db.prepare(`SELECT
      p.id,p.title,p.body,p.project_id,p.content_version,p.status,p.editorial_stage,p.schedule_mode,
      p.scheduled_at_utc,p.schedule_timezone,p.publication_kind,p.content_format,
      p.source_type,p.source_ref,pr.name AS project_name,
      (SELECT m.relative_path FROM media m WHERE m.post_id=p.id
        ORDER BY m.sort_order,m.created_at,m.id LIMIT 1) AS thumbnail_path,
      (SELECT GROUP_CONCAT(DISTINCT a.platform)
        FROM post_targets pt JOIN social_accounts a ON a.id=pt.account_id
        WHERE pt.post_id=p.id AND pt.enabled=1) AS platforms_csv
    FROM posts p JOIN projects pr ON pr.id=p.project_id
    WHERE p.editorial_stage NOT IN ('ARCHIVED','TRASHED')
      AND p.schedule_mode='QUEUE'
      AND p.status NOT IN ('PUBLISHING','PARTIAL','PUBLISHED')
    ORDER BY p.updated_at DESC,p.created_at DESC,p.id
    LIMIT 1000`).all() as CalendarRow[];
}

function calendarView(row: CalendarRow): any {
  return {
    ...row,
    platforms: row.platforms_csv ? row.platforms_csv.split(',').filter(Boolean) : []
  };
}

export async function registerCalendarRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/calendar', async (request, reply) => {
    try {
      const query = request.query as { from?: unknown; to?: unknown };
      const from = parseRangeValue(query.from, 'from');
      const to = parseRangeValue(query.to, 'to');
      const fromMs = new Date(from).getTime();
      const toMs = new Date(to).getTime();
      if (toMs <= fromMs) return reply.code(400).send({ error: 'to должен быть позже from' });
      if (toMs - fromMs > 1000 * 60 * 60 * 24 * 93) {
        return reply.code(400).send({ error: 'Диапазон календаря не может превышать 93 дня' });
      }
      const items = calendarRows(from, to).map(calendarView);
      const queueItems = queueRows().map(calendarView);
      return { from, to, count: items.length, queueCount: queueItems.length, items, queueItems, proposalItems:proposalRows(from,to) };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}
