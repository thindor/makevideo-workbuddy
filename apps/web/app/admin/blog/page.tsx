'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row, type RowAction } from '../_components/DataTable';
import Modal from '../_components/Modal';

const actions: RowAction[] = [
  {
    label: '发布',
    tone: 'primary',
    show: (row) => row.status !== 'PUBLISHED',
    run: (row) => apiRequest(`/admin/blogs/${row.id}/publish`, { method: 'POST', body: JSON.stringify({}) }),
  },
  {
    label: '下线',
    show: (row) => row.status === 'PUBLISHED',
    confirm: '下线后该文章不再展示在官网动态，确认继续吗？',
    run: (row) => apiRequest(`/admin/blogs/${row.id}/offline`, { method: 'POST', body: JSON.stringify({}) }),
  },
  {
    label: '删除',
    tone: 'danger',
    confirm: '删除后文章将标记为下线且无法恢复，确认删除吗？',
    run: (row) => apiRequest(`/admin/blogs/${row.id}`, { method: 'DELETE' }),
  },
];

type BlogForm = {
  title: string;
  slug: string;
  summary: string;
  content: string;
  coverKey: string;
  author: string;
  tags: string;
  seo: string;
};
const emptyForm: BlogForm = {
  title: '', slug: '', summary: '', content: '', coverKey: '', author: '', tags: '', seo: '{}',
};

function formFromRow(row: Row): BlogForm {
  return {
    title: String(row.title ?? ''),
    slug: String(row.slug ?? ''),
    summary: String(row.summary ?? ''),
    content: String(row.content ?? ''),
    coverKey: String(row.coverKey ?? ''),
    author: String(row.author ?? ''),
    tags: Array.isArray(row.tags) ? row.tags.join(', ') : '',
    seo: row.seo && typeof row.seo === 'object' ? JSON.stringify(row.seo, null, 2) : '{}',
  };
}

export default function AdminBlogPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [editing, setEditing] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<BlogForm>(emptyForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function openCreate() {
    setForm(emptyForm);
    setError('');
    setCreating(true);
  }
  function openEdit(row: Row) {
    setForm(formFromRow(row));
    setError('');
    setEditing(row);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    let seo: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(form.seo || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('SEO 配置必须是 JSON 对象');
      }
      seo = parsed as Record<string, unknown>;
    } catch (err) {
      setError(`SEO 配置解析失败：${(err as Error).message}`);
      return;
    }
    const body = {
      title: form.title.trim(),
      slug: form.slug.trim(),
      summary: form.summary.trim(),
      content: form.content,
      coverKey: form.coverKey.trim(),
      author: form.author.trim(),
      tags: form.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
      seo,
    };
    if (!body.title || !body.slug || !body.content.trim()) {
      setError('标题、slug 与正文均为必填');
      return;
    }
    setBusy(true);
    try {
      if (editing) {
        await apiRequest(`/admin/blogs/${editing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      } else {
        await apiRequest('/admin/blogs', { method: 'POST', body: JSON.stringify(body) });
      }
      setEditing(null);
      setCreating(false);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const columns: Column[] = [
    { key: 'title', label: '标题' },
    { key: 'slug', label: 'Slug', nowrap: true },
    {
      key: 'status',
      label: '状态',
      render: (row) => <span className={`badge ${row.status === 'PUBLISHED' ? 'ok' : 'gray'}`}>{row.status === 'PUBLISHED' ? '已发布' : row.status === 'DRAFT' ? '草稿' : row.status ?? '—'}</span>,
    },
    { key: 'author', label: '作者' },
    { key: 'version', label: '版本', nowrap: true, render: (row) => `v${row.version ?? 1}` },
    { key: 'publishedAt', label: '发布时间', nowrap: true, render: (row) => row.publishedAt ? new Date(row.publishedAt).toLocaleDateString('zh-CN') : '—' },
    { key: 'updatedAt', label: '更新时间', nowrap: true, render: (row) => row.updatedAt ? new Date(row.updatedAt).toLocaleDateString('zh-CN') : '—' },
    {
      key: 'ops',
      label: '操作',
      nowrap: true,
      render: (row) => (
        <div className="row-actions">
          <button className="mini-btn primary" type="button" onClick={() => openEdit(row)}>编辑</button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>动态内容</h1>
          <p>新建和编辑官网动态文章（创作笔记与产品动态）。正文支持 Markdown，保存新版本后版本号加一。</p>
        </div>
        <div className="row" style={{ flex: '0 0 auto' }}>
          <a className="btn" href="/blog">查看官网动态</a>
          <button className="btn primary" type="button" onClick={openCreate}>新建文章</button>
        </div>
      </div>

      <DataTable
        key={refreshKey}
        endpoint="/admin/blogs"
        columns={columns}
        actions={actions}
        searchPlaceholder="搜索标题或 Slug"
        emptyText="暂无动态文章"
      />

      {(creating || editing) && (
        <Modal title={editing ? `编辑文章 · ${editing.title}` : '新建文章'} onClose={() => { setCreating(false); setEditing(null); }} wide>
          <form onSubmit={submit}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 240px' }}>
                <label>标题</label>
                <input className="input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="文章标题" />
              </div>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label>Slug</label>
                <input className="input" required value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="url-friendly-slug" />
              </div>
            </div>
            <div className="field">
              <label>摘要</label>
              <input className="input" value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} placeholder="一句话摘要" />
            </div>
            <div className="field">
              <label>正文（Markdown）</label>
              <textarea className="textarea" required value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder={'# 标题\n\n正文内容，支持 Markdown…'} />
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label>封面对象键</label>
                <input className="input" value={form.coverKey} onChange={(e) => setForm({ ...form, coverKey: e.target.value })} placeholder="选填" />
              </div>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label>作者</label>
                <input className="input" value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} placeholder="选填" />
              </div>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label>标签（逗号分隔）</label>
                <input className="input" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="视频, 教程" />
              </div>
            </div>
            <div className="field">
              <label>SEO 配置（JSON 对象）</label>
              <textarea className="textarea" style={{ minHeight: 90 }} value={form.seo} onChange={(e) => setForm({ ...form, seo: e.target.value })} placeholder={'{"title": "页面标题", "description": "描述"}'} />
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => { setCreating(false); setEditing(null); }}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '保存中…' : '保存文章'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
