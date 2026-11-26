'use client';

import { useEffect } from 'react';
import { apiRequest } from '../../lib/api';

/** 把后台配置的主题色同步到全站 CSS 变量，管理员保存后立即生效。 */
export function ThemeSync() {
  useEffect(() => {
    let alive = true;
    apiRequest<{ themeColor?: string; siteName?: string }>('/public/site')
      .then((site) => {
        if (!alive) return;
        const color = String(site?.themeColor ?? '').trim();
        if (!/^#[0-9a-fA-F]{6}$/.test(color)) return;
        const root = document.documentElement;
        root.style.setProperty('--primary', color);
        root.style.setProperty('--primary-soft', `color-mix(in srgb, ${color} 12%, white)`);
        if (site?.siteName) document.title = `${site.siteName} · 公众号文章转视频`;
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return null;
}
