import type { FastifyInstance } from 'fastify';
import { sessionAdmin } from '../admin-auth.js';
import { db } from '../db.js';
import { config } from '../config.js';
import { serializeRichText, plainTextToRichText } from '../rich-text.js';
import { createDraftPost } from '../post-creation.js';
import { saveImageVersioned, saveVideoVersioned } from '../media.js';
import { resolveScheduleInput } from '../schedule-time.js';

export function registerPersonalDraft(app:FastifyInstance) {
  app.post('/api/max-personal/stories', async(request,reply)=>{
    if(!sessionAdmin(request.cookies.publikator_session)) return reply.code(403).send({error:'Войдите как владелец.'});
    let postId:string|undefined;
    try {
      const file=await request.file({limits:{files:1,fields:5,fileSize:config.maxVideoBytes}});
      if(!file) return reply.code(400).send({error:'Добавьте фото или видео.'});
      const field=(key:string)=>{
        const part=file.fields[key];
        return part && !Array.isArray(part) && part.type==='field' ? String(part.value).trim() : '';
      };
      const video=file.mimetype==='video/mp4';
      if(!video && !['image/jpeg','image/png','image/webp'].includes(file.mimetype)){
        file.file.resume();
        return reply.code(400).send({error:'Выберите JPEG, PNG, WebP или видео MP4.'});
      }
      const projectId=field('projectId');
      const title=field('title').slice(0,100);
      const scheduleTimezone=field('timezone');
      let time;
      try {
        if(!scheduleTimezone) throw Error();
        time=resolveScheduleInput({scheduledAtLocal:field('local'),scheduleTimezone});
      } catch {
        file.file.resume();
        return reply.code(400).send({error:'Проверьте часовой пояс и выберите однозначное местное время.'});
      }
      if(!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)){
        file.file.resume();
        return reply.code(400).send({error:'Выберите проект.'});
      }
      let bytes:Buffer|undefined;
      if(!video){
        const chunks:Buffer[]=[];
        let size=0;
        for await(const chunk of file.file){
          size+=chunk.length;
          if(size>config.maxImageBytes){ file.file.resume(); throw Error(); }
          chunks.push(chunk);
        }
        if(file.file.truncated) throw Error();
        bytes=Buffer.concat(chunks);
      }
      const id:string=db.transaction(()=>{
        const post=createDraftPost({projectId,title:'MAX · '+(title || 'Личная история'),body:'',
          bodyRichJson:serializeRichText(plainTextToRichText('')),allowMediaOnlyDraft:true,
          scheduleMode:'AT',scheduledAt:time.scheduledAtUtc,scheduledAtUtc:time.scheduledAtUtc,
          scheduleTimezone:time.scheduleTimezone,publicationKind:'STORY',contentFormat:'STORY_SEQUENCE',
          targetAccountIds:[]});
        db.prepare("UPDATE posts SET source_type='max-personal-story',content_format=? WHERE id=?")
          .run(video?'VERTICAL_VIDEO':'STORY_SEQUENCE',post.id);
        return post.id;
      })();
      postId=id;
      if(video) await saveVideoVersioned(id,file.filename,file.file,1);
      else await saveImageVersioned(id,file.filename,bytes!,1);
      return reply.code(201).send({id,status:'DRAFT',scheduledAtUtc:time.scheduledAtUtc});
    } catch {
      if(postId) db.prepare("DELETE FROM posts WHERE id=? AND source_type='max-personal-story' AND status='DRAFT' AND content_version=1").run(postId);
      return reply.code(400).send({error:'Не удалось сохранить историю. Проверьте файл. Для видео нужен вертикальный MP4 9:16, H.264, звук AAC или без звука.'});
    }
  });
}
