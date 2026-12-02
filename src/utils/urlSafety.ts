/**
 * Validates and sanitizes URLs to protect against SSRF and illegal protocols.
 */
import { createLogger } from './logger';

const log = createLogger('UrlSafety');

export function isSafeExternalUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);

    // Only allow http and https
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      log.debug('Blocked URL: non-http(s) protocol', { protocol: parsed.protocol, url: urlStr });
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();

    // Block localhost, loopback, metadata services, and local private IP ranges
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)
    ) {
      log.debug('Blocked URL: local/private host', { hostname, url: urlStr });
      return false;
    }

    return true;
  } catch {
    log.debug('Blocked URL: unparseable', { url: urlStr });
    return false;
  }
}
