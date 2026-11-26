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

interface NavGroup {
  label: string;
  links: NavLink[];
}

const ADMIN_GROUPS: NavGroup[] = [
  {
    label: '概览',
    links: [{ href: '/admin', label: '运营概览', icon: '▦' }],
  },
  {
    label: '用户与内容',
    links: [
      { href: '/admin/users', label: '用户与权限', icon: '♙' },
      { href: '/admin/projects', label: '项目监控', icon: '◫' },
      { href: '/admin/admins', label: '管理员账号', icon: '♛' },
      { href: '/admin/blog', label: '动态内容', icon: '✎' },
    ],
  },
  {
    label: '商业化',
    links: [
      { href: '/admin/plans', label: '套餐与档位', icon: '★' },
      { href: '/admin/credit-packs', label: '积分包', icon: '◈' },
      { href: '/admin/orders', label: '订单核账', icon: '▤' },
      { href: '/admin/payments', label: '支付配置', icon: '¥' },
      { href: '/admin/credits', label: '积分规则', icon: '◇' },
    ],
  },
  {
    label: '能力配置',
    links: [
      { href: '/admin/models', label: '模型配置', icon: '⚡' },
      { href: '/admin/skills', label: 'Skills 管理', icon: '✦' },
    ],
  },
  {
    label: '系统维护',
    links: [
      { href: '/admin/deletions', label: '数据删除', icon: '⌫' },
      { href: '/admin/audit', label: '审计日志', icon: '▥' },
      { href: '/admin/oss', label: 'OSS 文件', icon: '☁' },
      { href: '/admin/settings', label: '站点设置', icon: '⚙' },
    ],
  },
];

const ADMIN_ROLES = ['SUPER_ADMIN', 'OPS_ADMIN', 'AUDITOR'];
type AuthState = 'loading' | 'ok' | 'noauth' | 'forbidden';

/** 当前路由属于哪个分组：/admin 只命中「概览」，其他按最长前缀匹配。 */
function groupIsActive(group: NavGroup, pathname: string) {
  return group.links.some((link) => (
    link.href === pathname || (link.href !== '/admin' && pathname.startsWith(`${link.href}/`))
  ));
}

/**
 * 管理后台专属外壳：侧边栏按业务分组，可折叠为图标模式。
 * 仅作用于 /admin 路由，不影响用户后台导航。
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [state, setState] = useState<AuthState>('loading');
  const [collapsed, setCollapsed] = useState(false);
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCollapsed(window.localStorage.getItem('admin-sidebar-collapsed') === '1');
    const stored = window.localStorage.getItem('admin-sidebar-groups');
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as Record<string, boolean>;
        if (parsed && typeof parsed === 'object') {
          setClosedGroups(parsed);
          return;
        }
      } catch {
        // 坏数据忽略，回落到默认分组状态
      }
    }
    // 默认只展开当前所在分组，其他分组纵向收起，减少菜单占用高度
    const initial: Record<string, boolean> = {};
    ADMIN_GROUPS.forEach((group) => { initial[group.label] = !groupIsActive(group, pathname); });
    initial['其他'] = true;
    setClosedGroups(initial);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // 切换页面时自动展开目标分组，避免点进子页面后找不到所在位置
    const active = ADMIN_GROUPS.find((group) => groupIsActive(group, pathname));
    if (active) {
      setClosedGroups((current) => {
        if (current[active.label] !== false) return { ...current, [active.label]: false };
        return current;
      });
    }
  }, [pathname]);

  function toggleCollapsed() {
    setCollapsed((current) => {
      window.localStorage.setItem('admin-sidebar-collapsed', current ? '0' : '1');
      return !current;
    });
  }

  function toggleGroup(label: string) {
    setClosedGroups((current) => {
      const next = { ...current, [label]: !current[label] };
      window.localStorage.setItem('admin-sidebar-groups', JSON.stringify(next));
      return next;
    });
  }

  useEffect(() => {
    let alive = true;
    apiRequest<AuthUser>('/auth/me')
      .then((u) => {
        if (!alive) return;
        if (!ADMIN_ROLES.includes(u.role)) {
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
  }, []);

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

  return (
    <div className={`shell shell-admin ${collapsed ? 'shell-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="side-head">
          <a className="brand" href="/admin">{collapsed ? '文' : <>文章转<span>视频</span></>}</a>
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

        {ADMIN_GROUPS.map((group) => {
          const isClosed = !collapsed && Boolean(closedGroups[group.label]);
          return (
            <div className="side-group-block" key={group.label}>
              <button
                type="button"
                className={`side-group side-group-toggle ${groupIsActive(group, pathname) ? 'active' : ''}`}
                onClick={() => toggleGroup(group.label)}
                aria-expanded={!isClosed}
                title={collapsed ? group.label : undefined}
              >
                <span>{collapsed ? '' : group.label}</span>
                {!collapsed && <span className="group-caret">{isClosed ? '▸' : '▾'}</span>}
              </button>
              {(!isClosed || collapsed) && group.links.map((link) => (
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
            </div>
          );
        })}

        <div className="spacer" />
        <div className="side-group-block">
          <button
            type="button"
            className={`side-group side-group-toggle ${closedGroups['其他'] ? '' : 'active'}`}
            onClick={() => toggleGroup('其他')}
            aria-expanded={!closedGroups['其他']}
            title={collapsed ? '其他' : undefined}
          >
            <span>{collapsed ? '' : '其他'}</span>
            {!collapsed && <span className="group-caret">{closedGroups['其他'] ? '▸' : '▾'}</span>}
          </button>
          {(!closedGroups['其他'] || collapsed) && (
            <>
              <a className="side-link" href="/dashboard" title={collapsed ? '用户后台' : undefined}>
                <span className="ico">◧</span>{!collapsed && <span>用户后台</span>}
              </a>
              <a className="side-link" href="/" title={collapsed ? '返回官网' : undefined}>
                <span className="ico">←</span>{!collapsed && <span>返回官网</span>}
              </a>
            </>
          )}
        </div>
      </aside>
      <div className="shell-main">
        <div className="shell-top">
          <div className="small muted">管理后台</div>
          <div className="row-between" style={{ gap: 12, flexWrap: 'nowrap' }}>
            <span className="small muted">{user?.email}</span>
            <button className="mini-btn" type="button" onClick={logout}>退出登录</button>
          </div>
        </div>
        <div className="shell-body">
          <div className="wrap">{children}</div>
        </div>
      </div>
    </div>
  );
}
