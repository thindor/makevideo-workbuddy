import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AppError, ErrorCode } from '../common/errors';

export const MEDIA_FETCH_TIMEOUT_MS = 15_000;
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function stripBrackets(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '').replace(/^\[/, '').replace(/\]$/, '');
}

/** 覆盖常见私网段、回环、链路本地、CGNAT 与云厂商元数据地址。 */
export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase();
  if (ip.includes(':')) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // fe80::/10
    const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return ip.startsWith('::ffff:');
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata' ||
    hostname.endsWith('.metadata') ||
    hostname === 'metadata.google.internal' ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local')
  ) {
    return true;
  }
  return isIP(hostname) > 0 ? isPrivateAddress(hostname) : false;
}

/** 校验 URL 指向公网资源，阻止内网 / 本地 / 元数据服务访问。 */
export async function validatePublicUrl(raw: string): Promise<URL> {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    throw new AppError(ErrorCode.INVALID_INPUT, '资源链接格式不正确', 400);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new AppError(ErrorCode.INVALID_INPUT, '仅支持 http / https 资源', 400);
  }
  if (target.username || target.password) {
    throw new AppError(ErrorCode.INVALID_INPUT, '资源链接不允许包含用户名或密码', 400);
  }
  const hostname = stripBrackets(target.hostname);
  if (isBlockedHostname(hostname)) {
    throw new AppError(ErrorCode.INVALID_INPUT, `不允许访问本地或内网地址：${hostname}`, 400);
  }
  let addresses: Array<{ address: string }>;
  if (isIP(hostname)) {
    addresses = [{ address: hostname }];
  } else {
    try {
      addresses = await lookup(hostname, { all: true });
    } catch {
      throw new AppError(ErrorCode.INVALID_INPUT, '资源域名解析失败', 400);
    }
  }
  if (addresses.length === 0) {
    throw new AppError(ErrorCode.INVALID_INPUT, '资源域名解析不到可用地址', 400);
  }
  const blocked = addresses.find((entry) => isPrivateAddress(entry.address));
  if (blocked) {
    throw new AppError(ErrorCode.INVALID_INPUT, `资源域名解析到内网地址（${blocked.address}），拒绝抓取`, 400);
  }
  return target;
}

/** 根据来源页面推断下载图片时应带的 Referer（公众号图片需带 mp.weixin.qq.com）。 */
export function refererFor(sourceUrl: string | null | undefined): string {
  if (!sourceUrl) return 'https://mp.weixin.qq.com/';
  try {
    const u = new URL(sourceUrl);
    if (u.hostname.endsWith('weixin.qq.com') || u.hostname.endsWith('qq.com')) {
      return 'https://mp.weixin.qq.com/';
    }
    return `${u.origin}/`;
  } catch {
    return 'https://mp.weixin.qq.com/';
  }
}
