'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

const LINKS = [
  { href: '/', label: '首页' },
  { href: '/features', label: '功能' },
  { href: '/pricing', label: '定价' },
  { href: '/blog', label: '动态' },
  { href: '/faq', label: 'FAQ' },
];

export function SiteHeader() {
  const pathname = usePathname() || '/';
  const [loggedIn, setLoggedIn] = useState(false);

  useEffect(() => {
    let alive = true;
    apiRequest('/auth/me')
      .then(() => {
        if (alive) setLoggedIn(true);
      })
      .catch(() => {
        if (alive) setLoggedIn(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 后台有自己的完整侧边栏与顶栏，官网顶栏不再重复出现（避免「两个头」）。
  if (pathname.startsWith('/dashboard') || pathname.startsWith('/admin')) return null;

  function active(href: string) {
    if (href === '/') return pathname === '/';
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  return (
    <header className="topbar">
      <a className="brand" href="/">文转<span>视</span></a>
      <nav className="nav" style={{ flex: 1 }}>
        {LINKS.map((link) => (
          <a key={link.href} href={link.href} className={active(link.href) ? 'active' : ''}>
            {link.label}
          </a>
        ))}
        <span className="spacer" />
        {loggedIn ? (
          <a className="btn primary" href="/dashboard">控制台</a>
        ) : (
          <>
            <a href="/login">登录</a>
            <a className="btn primary" href="/register">免费注册</a>
          </>
        )}
      </nav>
    </header>
  );
}
