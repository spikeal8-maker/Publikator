import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from './config.js';

const TOOL_OUTPUT_LIMIT_BYTES = 4 * 1024 * 1024;
let reservedTempBytes = 0;

export class VideoSizeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoSizeLimitError';
  }
}

export type PreparedVideoUpload = {
  tempVideoPath: string;
  posterData: Buffer;
  sizeBytes: number;
  sha256: string;
  width: number;
  height: number;
  durationMs: number;
  fps: number | null;
  videoCodec: 'h264';
  audioCodec: 'aac' | null;
  container: 'mp4';
  cleanup: () => Promise<void>;
};

type ProbeStream = {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
};

type ProbeResult = {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    duration?: string;
  };
};

function reserveTempBudget(): () => void {
  const reservation = config.maxVideoBytes + config.maxImageBytes;
  if (reservation > config.mediaTempBudgetBytes || reservedTempBytes + reservation > config.mediaTempBudgetBytes) {
    throw new Error('Недостаточно временного дискового бюджета для обработки видео');
  }
  reservedTempBytes += reservation;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reservedTempBytes = Math.max(0, reservedTempBytes - reservation);
  };
}

function chunkBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  if (typeof chunk === 'string') return Buffer.from(chunk);
  throw new Error('Видео upload содержит неподдерживаемый тип chunk');
}

function runTool(command: string, args: string[], context: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      timeout: config.mediaProcessingTimeoutMs,
      maxBuffer: TOOL_OUTPUT_LIMIT_BYTES,
      windowsHide: true,
      encoding: 'utf8'
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message || '').trim();
        reject(new Error(`${context}: ${detail || 'процесс завершился с ошибкой'}`));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function parseFrameRate(value: string | undefined): number | null {
  if (!value || value === '0/0') return null;
  const match = value.match(/^(-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
  if (match) {
    const denominator = Number(match[2]);
    const numerator = Number(match[1]);
    if (denominator > 0 && Number.isFinite(numerator)) {
      const result = numerator / denominator;
      return result > 0 && Number.isFinite(result) ? result : null;
    }
  }
  const numeric = Number(value);
  return numeric > 0 && Number.isFinite(numeric) ? numeric : null;
}

function parsePositiveSeconds(value: string | undefined): number | null {
  const parsed = Number(value);
  return parsed > 0 && Number.isFinite(parsed) ? parsed : null;
}

function multipartLimitError(error: unknown, input: AsyncIterable<unknown>): boolean {
  if ((input as { truncated?: boolean }).truncated) return true;
  if (!(error instanceof Error)) return false;
  return error.name === 'RequestFileTooLargeError'
    || error.message.includes('request file too large')
    || error.message.includes('File too large')
    || error.message.includes('fileSize');
}

async function probeCanonicalVideo(videoPath: string, originalName: string): Promise<Omit<PreparedVideoUpload, 'tempVideoPath' | 'posterData' | 'sizeBytes' | 'sha256' | 'cleanup'>> {
  if (path.extname(originalName).toLowerCase() !== '.mp4') {
    throw new Error('Video v1 принимает только файлы с расширением .mp4');
  }
  const output = await runTool(config.ffprobePath, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    videoPath
  ], 'ffprobe не смог прочитать видео');

  let probe: ProbeResult;
  try {
    probe = JSON.parse(output) as ProbeResult;
  } catch {
    throw new Error('ffprobe вернул некорректный JSON');
  }

  const formatNames = String(probe.format?.format_name || '').split(',').map((value) => value.trim().toLowerCase());
  if (!formatNames.includes('mp4')) throw new Error('Video v1 принимает только MP4 container');

  const videoStreams = (probe.streams || []).filter((stream) => stream.codec_type === 'video');
  if (videoStreams.length !== 1) throw new Error('Video v1 требует ровно один video stream');
  const video = videoStreams[0]!;
  if (String(video.codec_name || '').toLowerCase() !== 'h264') {
    throw new Error(`Video v1 поддерживает только H.264, получен ${video.codec_name || 'unknown'}`);
  }
  if (!Number.isInteger(video.width) || !Number.isInteger(video.height) || Number(video.width) <= 0 || Number(video.height) <= 0) {
    throw new Error('ffprobe не вернул корректные размеры video stream');
  }

  const audioStreams = (probe.streams || []).filter((stream) => stream.codec_type === 'audio');
  const unsupportedAudio = audioStreams.find((stream) => String(stream.codec_name || '').toLowerCase() !== 'aac');
  if (unsupportedAudio) {
    throw new Error(`Video v1 поддерживает AAC либо отсутствие аудио, получен ${unsupportedAudio.codec_name || 'unknown'}`);
  }

  const durationSeconds = parsePositiveSeconds(probe.format?.duration) ?? parsePositiveSeconds(video.duration);
  if (durationSeconds == null) throw new Error('ffprobe не вернул положительную длительность видео');
  const durationMs = Math.max(1, Math.round(durationSeconds * 1000));
  const fps = parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate);

  return {
    width: Number(video.width),
    height: Number(video.height),
    durationMs,
    fps,
    videoCodec: 'h264',
    audioCodec: audioStreams.length ? 'aac' : null,
    container: 'mp4'
  };
}

async function generatePoster(videoPath: string, durationMs: number, posterPath: string): Promise<void> {
  const durationSeconds = durationMs / 1000;
  const seekSeconds = durationSeconds < 2 ? Math.max(0, durationSeconds / 2) : 1;
  const run = (seek: number) => runTool(config.ffmpegPath, [
    '-nostdin',
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-ss', seek.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-q:v', '2',
    posterPath
  ], 'ffmpeg не смог создать poster');

  try {
    await run(seekSeconds);
  } catch (error) {
    if (seekSeconds === 0) throw error;
    await run(0);
  }
}

export async function prepareVideoUpload(originalName: string, input: AsyncIterable<unknown>): Promise<PreparedVideoUpload> {
  await fs.mkdir(config.mediaTempDir, { recursive: true });
  const releaseReservation = reserveTempBudget();
  const token = crypto.randomUUID();
  const tempVideoPath = path.join(config.mediaTempDir, `${token}.mp4`);
  const tempPosterPath = path.join(config.mediaTempDir, `${token}.poster.jpg`);
  let keepVideo = false;

  try {
    const hash = crypto.createHash('sha256');
    const file = await fs.open(tempVideoPath, 'wx');
    let sizeBytes = 0;
    try {
      try {
        for await (const rawChunk of input) {
          const chunk = chunkBuffer(rawChunk);
          sizeBytes += chunk.byteLength;
          if (sizeBytes > config.maxVideoBytes) {
            throw new VideoSizeLimitError(`Видео больше допустимого лимита ${config.maxVideoBytes} байт`);
          }
          hash.update(chunk);
          await file.write(chunk);
        }
      } catch (error) {
        if (error instanceof VideoSizeLimitError) throw error;
        if (multipartLimitError(error, input)) {
          throw new VideoSizeLimitError(`Видео больше допустимого лимита ${config.maxVideoBytes} байт`);
        }
        throw error;
      }
    } finally {
      await file.close();
    }
    if ((input as { truncated?: boolean }).truncated) {
      throw new VideoSizeLimitError(`Видео больше допустимого лимита ${config.maxVideoBytes} байт`);
    }
    if (sizeBytes === 0) throw new Error('Видео файл пуст');

    const metadata = await probeCanonicalVideo(tempVideoPath, originalName);
    await generatePoster(tempVideoPath, metadata.durationMs, tempPosterPath);
    const posterData = await fs.readFile(tempPosterPath);
    if (!posterData.length) throw new Error('ffmpeg создал пустой poster');
    await fs.unlink(tempPosterPath).catch(() => undefined);
    keepVideo = true;

    let cleaned = false;
    return {
      tempVideoPath,
      posterData,
      sizeBytes,
      sha256: hash.digest('hex'),
      ...metadata,
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        await fs.unlink(tempVideoPath).catch(() => undefined);
        await fs.unlink(tempPosterPath).catch(() => undefined);
        releaseReservation();
      }
    };
  } catch (error) {
    await fs.unlink(tempPosterPath).catch(() => undefined);
    await fs.unlink(tempVideoPath).catch(() => undefined);
    releaseReservation();
    throw error;
  } finally {
    if (!keepVideo) await fs.unlink(tempPosterPath).catch(() => undefined);
  }
}

export async function cleanupVideoTemp(): Promise<void> {
  await fs.rm(config.mediaTempDir, { recursive: true, force: true });
  await fs.mkdir(config.mediaTempDir, { recursive: true });
  reservedTempBytes = 0;
}

// An explicit, ephemeral copy of a canonical clip. Never used by the dispatcher.
export const copyFrames = new Map<string, [number,number]>([
  ['square',[1080,1080]], ['portrait',[1080,1350]],
  ['vertical',[1080,1920]], ['wide',[1920,1080]]
]);
export const copyBytes = Math.min(config.maxVideoBytes,32 * 1024 * 1024);
export const copySeconds = 60;
export class ClipInputError extends Error {}

export async function makeClipCopy(originalName: string, input: AsyncIterable<unknown>, preset: string, fit: string) {
  const size = copyFrames.get(preset);
  if (!size || !['contain','crop'].includes(fit)) throw new ClipInputError('Выберите размер и способ кадрирования.');
  const [width,height] = size;
  const source = await prepareVideoUpload(originalName,input);
  const output = source.tempVideoPath + '.copy.mp4';
  // Reuse the temporary budget, including the output and the MP4 muxer's last packet.
  const reservation = copyBytes + 1024 * 1024;
  let reserved = false;
  try {
    if (source.sizeBytes > copyBytes || source.durationMs > copySeconds * 1000 ||
      source.width * source.height > 3840 * 2160 || source.width > 4 * source.height ||
      source.height > 4 * source.width || !source.fps || source.fps > 60) {
      throw new ClipInputError('Для копии выберите ролик до минуты, до 4K и до 60 кадров в секунду.');
    }
    if (reservedTempBytes + reservation > config.mediaTempBudgetBytes) {
      throw new ClipInputError('Для копии не хватает временного места. Попробуйте позже.');
    }
    reservedTempBytes += reservation;
    reserved = true;
    const frame = width + ':' + height;
    const scale = fit === 'contain'
      ? 'scale=' + frame + ':force_original_aspect_ratio=decrease:force_divisible_by=2,pad=' + frame + ':(ow-iw)/2:(oh-ih)/2:color=black'
      : 'scale=' + frame + ':force_original_aspect_ratio=increase:force_divisible_by=2,crop=' + frame;
    await runTool(config.ffmpegPath, [
      '-nostdin','-v','error','-n','-filter_threads','1','-threads','2',
      '-protocol_whitelist','file','-f','mp4','-i',source.tempVideoPath,
      '-map','0:v:0','-map','0:a?','-map_metadata','-1','-map_chapters','-1',
      '-vf',scale + ',setsar=1,format=yuv420p','-fps_mode','passthrough','-c:v','libx264','-preset','veryfast','-threads','2',
      '-crf','22','-c:a','copy','-fs',String(copyBytes),'-movflags','+faststart',output
    ],'Не удалось подготовить копию MP4');
    const stat = await fs.stat(output);
    if (!stat.size || stat.size >= copyBytes) throw new ClipInputError('Копия слишком большая. Выберите более короткое видео.');
    const clip = await probeCanonicalVideo(output,'copy.mp4');
    if (clip.width !== width || clip.height !== height || clip.audioCodec !== source.audioCodec ||
        Math.abs(clip.durationMs - source.durationMs) > 200) {
      throw new ClipInputError('Не удалось сохранить параметры ролика. Исходный файл не изменён.');
    }
    return await fs.readFile(output);
  } finally {
    await fs.unlink(output).catch(()=>undefined);
    if (reserved) reservedTempBytes -= reservation;
    await source.cleanup();
  }
}
