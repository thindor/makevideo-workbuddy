'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { apiRequest } from '../../../lib/api';

interface AuthUser {
  id: string;
  email: string;
  role: string;
  workspaceId: string;
}

interface NavLink {
  href: string;
  label: string;
  icon: string;
}

const DASH_LINKS: NavLink[] = [
  { href: '/dashboard', label: '概览', icon: '▦' },
  { href: '/dashboard/projects', label: '我的项目', icon: '◫' },
  { href: '/dashboard/workbench', label: '制作工作台', icon: '✎' },
  { href: '/dashboard/credits', label: '积分与账单', icon: '◈' },
  { href: '/dashboard/subscription', label: '我的订阅', icon: '★' },
  { href: '/dashboard/orders', label: '订单', icon: '▤' },
  { href: '/dashboard/assets', label: '素材库', icon: '▣' },
  { href: '/dashboard/settings', label: '账号设置', icon: '⚙' },
];

const ADMIN_LINKS: NavLink[] = [
  { href: '/admin', label: '运营概览', icon: '▦' },
  { href: '/admin/users', label: '用户与权限', icon: '♙' },
  { href: '/admin/plans', label: '套餐与档位', icon: '★' },
  { href: '/admin/orders', label: '订单核账', icon: '▤' },
  { href: '/admin/credits', label: '积分规则', icon: '◈' },
  { href: '/admin/models', label: '模型与 Skills', icon: '⚡' },
  { href: '/admin/blog', label: '动态内容', icon: '✎' },
  { href: '/admin/settings', label: '站点设置', icon: '⚙' },
];

const ADMIN_ROLES = ['SUPER_ADMIN', 'OPS_ADMIN', 'AUDITOR'];

type AuthState = 'loading' | 'ok' | 'noauth' | 'forbidden';

export function Shell({ children, variant = 'dashboard', bare = false }: { children: ReactNode; variant?: 'dashboard' | 'admin'; bare?: boolean }) {
  const pathname = usePathname();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [state, setState] = useState<AuthState>('loading');
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(window.localStorage.getItem('dash-sidebar-collapsed') === '1');
  }, []);

  function toggleCollapsed() {
    setCollapsed((current) => {
      window.localStorage.setItem('dash-sidebar-collapsed', current ? '0' : '1');
      return !current;
    });
  }

  useEffect(() => {
    let alive = true;
    apiRequest<AuthUser>('/auth/me')
      .then((u) => {
        if (!alive) return;
        if (variant === 'admin' && !ADMIN_ROLES.includes(u.role)) {
          setUser(u);
          setState('forbidden');
          return;
        }
        setUser(u);
        setState('ok');
      })
      .catch(() => {
        if (alive) setState('noauth');
      });
    return () => {
      alive = false;
    };
  }, [variant]);

  async function logout() {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // 即便退出接口失败，仍清除前端会话提示并跳转
    }
    window.location.href = '/login';
  }

  if (state === 'loading') {
    return <main className="page"><div className="state-box loading"><i className="spin" /> 会话校验中…</div></main>;
  }

  if (state !== 'ok') {
    const forbidden = state === 'forbidden';
    return (
      <main className="page">
        <div className="wrap">
          <div className="auth-card" style={{ margin: '40px auto' }}>
            <h1>{forbidden ? '403 · 无权访问' : '请先登录'}</h1>
            <p className="lead">
              {forbidden
                ? '当前账号不是管理员，无法访问管理后台。如需权限请联系超级管理员。'
                : '该页面需要登录后才能访问，请先使用你的账号登录。'}
            </p>
            <a className="btn primary" href="/login">前往登录</a>
            <div className="auth-foot"><a href="/">返回官网首页</a></div>
          </div>
        </div>
      </main>
    );
  }

  const links = variant === 'admin' ? ADMIN_LINKS : DASH_LINKS;
  const title = variant === 'admin' ? '管理后台' : '用户后台';
  const home = variant === 'admin' ? '/admin' : '/dashboard';

  return (
    <div className={`shell shell-${variant} ${collapsed ? 'shell-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="side-head">
          <a className="brand" href={home}>{collapsed ? '文' : <>文章转<span>视频</span></>}</a>
          <button
            className="collapse-btn"
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? '展开侧边栏' : '折叠侧边栏'}
            aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
          >
            {collapsed ? '»' : '«'}
          </button>
        </div>
        <div className={`side-group ${collapsed ? 'side-group-mini' : ''}`}>{collapsed ? '' : title}</div>
        {links.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className={`side-link ${pathname === link.href ? 'active' : ''}`}
            title={collapsed ? link.label : undefined}
          >
            <span className="ico">{link.icon}</span>
            {!collapsed && <span>{link.label}</span>}
          </a>
        ))}
        <div className="spacer" />
        <div className={`side-group ${collapsed ? 'side-group-mini' : ''}`}>{collapsed ? '' : '其他'}</div>
        {ADMIN_ROLES.includes(user?.role ?? '') && (
          <a className="side-link" href="/admin" title={collapsed ? '管理后台' : undefined}>
            <span className="ico">⚙</span>{!collapsed && <span>管理后台</span>}
          </a>
        )}
        <a className="side-link" href="/" title={collapsed ? '返回官网' : undefined}>
          <span className="ico">←</span>{!collapsed && <span>返回官网</span>}
        </a>
      </aside>
      <div className="shell-main">
        <div className="shell-top">
          <div className="small muted">{title}</div>
          <div className="row-between" style={{ gap: 12, flexWrap: 'nowrap' }}>
            <span className="small muted">{user?.email}</span>
            <button className="mini-btn" type="button" onClick={logout}>退出登录</button>
          </div>
        </div>
        <div className="shell-body">
          {bare ? children : <div className="wrap">{children}</div>}
        </div>
      </div>
    </div>
  );
}

export function DashboardShell({ children, bare }: { children: ReactNode; bare?: boolean }) {
  return <Shell variant="dashboard" bare={bare}>{children}</Shell>;
}

export function AdminShell({ children }: { children: ReactNode }) {
  return <Shell variant="admin">{children}</Shell>;
}
