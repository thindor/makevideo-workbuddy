'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

interface BlogItem {
  id?: string;
  slug: string;
  title: string;
  summary?: string;
  coverUrl?: string;
  cover?: string;
  author?: string;
  publishedAt?: string;
  createdAt?: string;
  tags?: string[] | string;
  category?: string;
}

interface BlogResponse {
  items: BlogItem[];
  total: number;
  page: number;
  pageSize: number;
  categories: string[];
}

function toArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [value];
    } catch {
      return [value];
    }
  }
  return [];
}

function normalize(raw: unknown): BlogResponse {
  const root = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : (root.items ?? root.posts ?? root.data ?? []);
  const items: BlogItem[] = (Array.isArray(list) ? list : []).map((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const tags = toArray(item.tags);
    return {
      id: item.id ? String(item.id) : undefined,
      slug: String(item.slug ?? item.id ?? ''),
      title: String(item.title ?? '未命名文章'),
      summary: item.summary ? String(item.summary) : undefined,
      coverUrl: item.coverUrl ? String(item.coverUrl) : item.cover ? String(item.cover) : undefined,
      author: item.author ? String(item.author) : undefined,
      publishedAt: item.publishedAt ? String(item.publishedAt) : item.createdAt ? String(item.createdAt) : undefined,
      tags,
      category: item.category ? String(item.category) : tags[0],
    };
  }).filter((item) => item.slug);
  const categoriesRaw = root.categories ?? root.tags ?? [];
  const categories = toArray(categoriesRaw).length
    ? toArray(categoriesRaw)
    : Array.from(new Set(items.map((i) => i.category).filter((c): c is string => !!c)));
  return {
    items,
    total: Number(root.total ?? items.length),
    page: Number(root.page ?? 1),
    pageSize: Number(root.pageSize ?? 12),
    categories,
  };
}

function fmtDate(value?: string) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
}

function BlogInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const page = Math.max(1, Number(searchParams.get('page') ?? 1) || 1);
  const category = searchParams.get('category') ?? '';

  const [data, setData] = useState<BlogResponse>({ items: [], total: 0, page: 1, pageSize: 12, categories: [] });
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    setState('loading');
    const query = new URLSearchParams({ page: String(page), pageSize: '12' });
    if (category) query.set('category', category);
    apiRequest<unknown>(`/public/blogs?${query.toString()}`)
      .then((res) => {
        setData(normalize(res));
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [page, category]);

  function go(nextPage: number, nextCategory: string) {
    const query = new URLSearchParams();
    if (nextPage > 1) query.set('page', String(nextPage));
    if (nextCategory) query.set('category', nextCategory);
    router.push(`/blog${query.toString() ? `?${query.toString()}` : ''}`);
  }

  const totalPages = Math.max(1, Math.ceil(data.total / (data.pageSize || 12)));

  return (
    <main className="page">
      <div className="wrap">
        <section className="hero" style={{ padding: '56px 0 24px' }}>
          <span className="tag">动态</span>
          <h1>创作笔记与<span className="grad">产品动态</span></h1>
          <p>关于文章转视频的实践经验、功能更新与使用技巧。</p>
        </section>

        <div className="tabs-inline" style={{ marginBottom: 24 }}>
          <button type="button" className={!category ? 'active' : ''} onClick={() => go(1, '')}>全部</button>
          {data.categories.map((cat) => (
            <button key={cat} type="button" className={category === cat ? 'active' : ''} onClick={() => go(1, cat)}>{cat}</button>
          ))}
        </div>

        {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载文章…</div>}
        {state === 'error' && <div className="error-box">文章加载失败：{error}。请稍后刷新重试。</div>}
        {state === 'ok' && data.items.length === 0 && (
          <div className="state-box">
            暂无{category ? `「${category}」分类的` : ''}文章。
            {category && <div style={{ marginTop: 12 }}><button className="btn" type="button" onClick={() => go(1, '')}>查看全部</button></div>}
          </div>
        )}

        {state === 'ok' && data.items.length > 0 && (
          <>
            <div className="blog-grid">
              {data.items.map((post) => (
                <a className="blog-card" key={post.id ?? post.slug} href={`/blog/${encodeURIComponent(post.slug)}`}>
                  <div className="blog-cover">
                    {post.coverUrl || post.cover
                      ? <img src={post.coverUrl || post.cover} alt={post.title} />
                      : <span>✦</span>}
                  </div>
                  <div className="body">
                    <h3>{post.title}</h3>
                    <div className="summary">{post.summary ?? '暂无摘要'}</div>
                    <div className="blog-meta">
                      {post.category && <span className="blog-tag">{post.category}</span>}
                      <span>{post.author ?? '编辑部'}</span>
                      <span>{fmtDate(post.publishedAt)}</span>
                    </div>
                  </div>
                </a>
              ))}
            </div>

            {totalPages > 1 && (
              <div className="pagination">
                <button type="button" disabled={page <= 1} onClick={() => go(page - 1, category)}>上一页</button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
                  <button key={n} type="button" className={n === page ? 'active' : ''} onClick={() => go(n, category)}>{n}</button>
                ))}
                <button type="button" disabled={page >= totalPages} onClick={() => go(page + 1, category)}>下一页</button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}

export default function BlogPage() {
  return (
    <Suspense fallback={<main className="page"><div className="wrap"><div className="state-box loading">加载动态中…</div></div></main>}>
      <BlogInner />
    </Suspense>
  );
}
