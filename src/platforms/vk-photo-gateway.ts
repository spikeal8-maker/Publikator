import { isIPv4 } from 'node:net';
import { Agent } from 'undici';
import { PlatformError } from './types.js';

// Apply only after validating the VK-supplied destination. Each upload owns the dispatcher.
export function vkPhotoDispatcher(): Agent | undefined {
  const gateway = process.env.PUBLIKATOR_SEARCH_GATEWAY?.trim();
  if (gateway && (!isIPv4(gateway) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(gateway))) {
    throw new PlatformError('VK: проверьте адрес внутреннего шлюза.');
  }
  // Same private SNI route as VK ID. TLS hostname verification remains enabled.
  return gateway ? new Agent({ connect: { lookup: ((_host: string, opts: any, cb: any) =>
    opts?.all ? cb(null, [{ address: gateway, family: 4 }]) : cb(null, gateway, 4)) as any } }) : undefined;
}
