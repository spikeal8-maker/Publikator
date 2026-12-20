import type { MediaRow } from '../media.js';
import type { Platform } from '../db.js';
import type { ContentFormat, PublicationKind } from '../domain/content-domain.js';
import type { PlatformTextCompilation } from '../platform-text.js';

export type PublishInput = {
  postId: string;
  title: string;
  text: string;
  textCompilation?: PlatformTextCompilation;
  media: MediaRow[];
  credentials: Record<string, unknown>;
  publicMediaUrls: string[];
  publicationKind?: PublicationKind;
  contentFormat?: ContentFormat;
};

export type PublishResult = {
  externalId: string;
  externalUrl?: string | null;
  raw?: unknown;
};

export interface SocialPublisher {
  platform: Platform;
  validate(input: PublishInput): void;
  publish(input: PublishInput): Promise<PublishResult>;
  publishUnit?(input: PublishInput, unitIndex: number): Promise<PublishResult>;
}

export class PlatformError extends Error {
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;
  readonly status?: number;
  readonly code?: string | number;

  constructor(message: string, options: { retryable?: boolean; outcomeUnknown?: boolean; status?: number; code?: string | number } = {}) {
    super(message);
    this.name = 'PlatformError';
    this.retryable = options.retryable ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
    this.status = options.status;
    this.code = options.code;
  }
}

/** A remote ID exists but the requested content could not be verified. Never retry the write. */
export class UnverifiedPublication extends PlatformError {
  constructor(message: string, readonly externalId: string, readonly externalUrl: string) {
    super(message, { outcomeUnknown: true, retryable: false });
  }
}

export function requireString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Не заполнено поле ${key}`);
  return value.trim();
}

export async function responseJson(response: Response, context: string): Promise<any> {
  const text = await response.text();
  let body: any;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!response.ok) {
    const status = response.status;
    throw new PlatformError(`${context}: HTTP ${status}: ${JSON.stringify(body)}`, {
      retryable: status === 425 || status === 429,
      outcomeUnknown: status === 408 || status >= 500,
      status
    });
  }
  return body;
}
