'use client';

import { usePathname } from 'next/navigation';

export function Footer() {
  const pathname = usePathname() || '/';
  const year = new Date().getFullYear();

  // 用户后台 / 管理后台只保留一行简版，避免大块页脚占用操作区。
  if (pathname.startsWith('/dashboard') || pathname.startsWith('/admin')) {
    return (
      <footer style={{ borderTop: '1px solid var(--border)', background: 'var(--surface)', padding: '10px 24px' }}>
        <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
          <span className="xsmall muted">© {year} 文转视</span>
          <nav className="row" style={{ gap: 14 }}>
            <a className="xsmall muted" href="/">官网</a>
            <a className="xsmall muted" href="/terms">条款</a>
            <a className="xsmall muted" href="/privacy">隐私</a>
          </nav>
        </div>
      </footer>
    );
  }

  return (
    <footer
      style={{
        borderTop: '1px solid var(--border)',
        background: 'var(--surface)',
        marginTop: 48,
        padding: '36px 0 28px',
      }}
    >
      <div className="wrap">
        <div className="row-between" style={{ alignItems: 'flex-start', gap: 28 }}>
          <div>
            <div className="brand" style={{ fontSize: 18 }}>文转<span>视</span></div>
            <p className="small muted" style={{ margin: '8px 0 0' }}>把公众号文章变成带演示的视频。</p>
          </div>
          <nav className="row" style={{ flexWrap: 'wrap', gap: 20 }}>
            <a className="small muted" href="/features">功能</a>
            <a className="small muted" href="/pricing">定价</a>
            <a className="small muted" href="/blog">动态</a>
            <a className="small muted" href="/faq">FAQ</a>
            <a className="small muted" href="/terms">服务条款</a>
            <a className="small muted" href="/privacy">隐私政策</a>
          </nav>
        </div>
        <div className="divider" style={{ margin: '24px 0 16px' }} />
        <div className="row-between" style={{ gap: 16, alignItems: 'flex-start' }}>
          <span className="xsmall muted">© {year} 文转视 · 保留所有权利</span>
          <span className="xsmall muted" style={{ maxWidth: 760, textAlign: 'right' }}>
            公众号内容复用声明：平台仅协助用户将自有或已获授权的公众号内容转换为视频，
            不提供内容搬运、洗稿或侵权发布服务；生成内容的版权与合规性由发布者自行负责。
          </span>
        </div>
      </div>
    </footer>
  );
}
