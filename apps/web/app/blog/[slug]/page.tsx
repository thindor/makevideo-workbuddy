'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { apiRequest } from '../../../lib/api';

interface Post {
  slug: string;
  title: string;
  summary?: string;
  content: string;
  coverUrl?: string;
  cover?: string;
  author?: string;
  publishedAt?: string;
  createdAt?: string;
  tags?: string[] | string;
  seo?: { title?: string; description?: string } | string;
}

function parseJson(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object') return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
  return null;
}

function toArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  const parsed = parseJson(value);
  if (parsed) return toArray(Object.keys(parsed));
  if (typeof value === 'string') {
    try {
      const arr = JSON.parse(value);
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [value];
    } catch {
      return [value];
    }
  }
  return [];
}

function normalize(raw: unknown): Post | null {
  const root = (raw ?? {}) as Record<string, unknown>;
  const source = (root.post ?? root.data ?? root) as Record<string, unknown>;
  const slug = String(source.slug ?? '');
  if (!slug) return null;
  const seo = parseJson(source.seo) ?? undefined;
  return {
    slug,
    title: String(source.title ?? '未命名文章'),
    summary: source.summary ? String(source.summary) : undefined,
    content: String(source.content ?? ''),
    coverUrl: source.coverUrl ? String(source.coverUrl) : source.cover ? String(source.cover) : undefined,
    author: source.author ? String(source.author) : undefined,
    publishedAt: source.publishedAt ? String(source.publishedAt) : source.createdAt ? String(source.createdAt) : undefined,
    tags: source.tags as Post['tags'],
    seo: seo ?? (source.seo ? String(source.seo) : undefined),
  };
}

/** 轻量 Markdown 渲染：仅识别标题/列表/段落，文本以 React 节点输出，避免 HTML 注入。 */
function Markdown({ content }: { content: string }) {
  const blocks: ReactNode[] = [];
  const lines = content.split(/\r?\n/);
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      blocks.push(level <= 2
        ? <h2 key={key++}>{heading[2]}</h2>
        : <h3 key={key++}>{heading[2]}</h3>);
      i++;
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      blocks.push(<ul key={key++}>{items.map((text, idx) => <li key={idx}>{text}</li>)}</ul>);
      continue;
    }
    if (/^\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(<ol key={key++}>{items.map((text, idx) => <li key={idx}>{text}</li>)}</ol>);
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|[-*]\s|\d+[.)]\s)/.test(lines[i].trim())) {
      paragraph.push(lines[i].trim());
      i++;
    }
    blocks.push(<p key={key++}>{paragraph.join(' ')}</p>);
  }
  return <>{blocks}</>;
}

function fmtDate(value?: string) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
}

export default function BlogDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params.slug ?? '');
  const [post, setPost] = useState<Post | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!slug) return;
    setState('loading');
    apiRequest<unknown>(`/public/blogs/${encodeURIComponent(slug)}`)
      .then((res) => {
        const parsed = normalize(res);
        if (!parsed) throw new Error('文章不存在');
        setPost(parsed);
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [slug]);

  useEffect(() => {
    if (!post) return;
    const seoTitle = (post.seo && typeof post.seo === 'object' ? post.seo.title : undefined) ?? post.title;
    document.title = `${seoTitle} · 文章转视频`;
  }, [post]);

  return (
    <main className="page">
      <div className="wrap">
        <div style={{ marginBottom: 20 }}><a className="btn ghost" href="/blog">← 返回动态列表</a></div>

        {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载文章…</div>}
        {state === 'error' && (
          <div className="error-box">
            文章加载失败：{error}。
            <div style={{ marginTop: 12 }}><a className="btn" href="/blog">返回列表</a></div>
          </div>
        )}

        {state === 'ok' && post && (
          <article className="article">
            <span className="tag">动态</span>
            <h1 style={{ marginTop: 14 }}>{post.title}</h1>
            <div className="meta">
              {post.author && <span>{post.author} · </span>}
              <span>{fmtDate(post.publishedAt)}</span>
            </div>
            {post.coverUrl || post.cover ? (
              <img src={post.coverUrl || post.cover} alt={post.title} style={{ width: '100%', borderRadius: 14, marginBottom: 28 }} />
            ) : null}
            {post.summary && <div className="notice">{post.summary}</div>}
            <div className="content"><Markdown content={post.content} /></div>
            {toArray(post.tags).length > 0 && (
              <div className="row" style={{ marginTop: 32, flexWrap: 'wrap' }}>
                {toArray(post.tags).map((tag) => <span className="blog-tag" key={tag}>#{tag}</span>)}
              </div>
            )}
          </article>
        )}
      </div>
    </main>
  );
}
