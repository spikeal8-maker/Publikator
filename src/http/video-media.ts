import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { db } from '../db.js';
import { saveVideoVersioned } from '../media.js';
import { sessionAdmin } from '../admin-auth.js';
import { VideoSizeLimitError, ClipInputError, copyBytes, copyFrames, copySeconds, makeClipCopy } from '../video-media.js';
import { contentMutationError, expectedContentVersion } from './content-version.js';

const IMMUTABLE_POST_STATUSES = new Set(['PUBLISHING', 'PUBLISHED', 'PARTIAL']);

export async function registerVideoMediaRoutes(app: FastifyInstance): Promise<void> {
  let activeCopy = false;
  app.get('/api/video/copy', async (request,reply) => {
    if (!sessionAdmin(request.cookies.publikator_session)) return reply.code(403).send({ error: 'Войдите как владелец.' });
    return { frames: Array.from(copyFrames, ([key,[width,height]]) => ({key,width,height})), maxBytes:copyBytes, maxSeconds:copySeconds };
  });
  app.post<{Querystring:{preset?:string; fit?:string}}>('/api/video/copy', async (request,reply) => {
    if (!sessionAdmin(request.cookies.publikator_session)) return reply.code(403).send({ error: 'Войдите как владелец.' });
    const {preset,fit} = request.query;
    if (!preset || !copyFrames.has(preset) || (fit !== 'contain' && fit !== 'crop')) {
      return reply.code(400).send({error:'Выберите пропорции и кадрирование.'});
    }
    if (activeCopy) return reply.code(429).send({error:'Уже готовится другая копия. Повторите позже.'});
    activeCopy = true;
    try {
      const part = await request.file({limits:{fileSize:copyBytes,files:1}});
      if (!part || part.mimetype !== 'video/mp4' || !/\.mp4$/i.test(part.filename)) {
        part?.file.resume();
        return reply.code(400).send({error:'Выберите MP4 (H.264, звук AAC или без звука).'});
      }
      const data = await makeClipCopy(part.filename,part.file,preset,fit);
      return reply.type('video/mp4').header('Cache-Control','no-store')
        .header('Content-Disposition','attachment; filename="copy.mp4"').send(data);
    } catch (error) {
      if (error instanceof VideoSizeLimitError) return reply.code(413).send({error:'Файл превышает лимит подготовки копии.'});
      if (error instanceof ClipInputError) return reply.code(400).send({error:error.message});
      return reply.code(400).send({error:'Не удалось обработать MP4. Проверьте кодек H.264, звук AAC и длину ролика.'});
    } finally { activeCopy = false; }
  });
  app.post('/api/posts/:id/video', async (request, reply) => {
    const params = request.params as { id: string };
    const post = db.prepare('SELECT status FROM posts WHERE id=?').get(params.id) as { status: string } | undefined;
    if (!post) return reply.code(404).send({ error: 'Пост не найден' });
    if (IMMUTABLE_POST_STATUSES.has(post.status)) {
      return reply.code(409).send({ error: 'Нельзя менять медиа после начала публикации' });
    }

    let part;
    try {
      part = await request.file({ limits: { fileSize: config.maxVideoBytes, files: 1 } });
    } catch (error) {
      return reply.code(413).send({ error: `Видео превышает допустимый multipart limit: ${error instanceof Error ? error.message : String(error)}` });
    }
    if (!part) return reply.code(400).send({ error: 'Файл не передан' });
    if (part.mimetype !== 'video/mp4') {
      part.file.resume();
      return reply.code(400).send({ error: 'Video v1 принимает только MIME video/mp4' });
    }

    try {
      const version = expectedContentVersion(request);
      const saved = await saveVideoVersioned(params.id, part.filename, part.file, version);
      return reply.code(201).send({
        ...saved.media,
        poster: saved.poster,
        contentVersion: saved.contentVersion
      });
    } catch (error) {
      if (error instanceof VideoSizeLimitError) return reply.code(413).send({ error: error.message });
      return contentMutationError(reply, error);
    }
  });
}
