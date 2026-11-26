'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';

interface Project {
  id: string;
  title: string;
  stage: string;
  scriptMode: string;
  aspectRatio: string;
  articleSourceId: string | null;
  hasOutput: boolean;
  createdAt: string;
  updatedAt: string;
}

const stageLabel: Record<string, string> = {
  DRAFT: '草稿', IMPORTING: '解析中', CONTENT_PENDING: '口播稿', AUDIO_PENDING: '配音',
  STORYBOARD_PENDING: '分镜', READY_TO_RENDER: '待合成', RENDERING: '合成中',
  QC_PENDING: '质检中', COMPLETED: '已完成', PARTIAL_FAILED: '部分失败',
};

function tone(stage: string) {
  if (stage === 'COMPLETED') return 'ok';
  if (stage === 'PARTIAL_FAILED') return '';
  return 'wait';
}

type Filter = 'all' | 'active' | 'completed' | 'failed';

function ProjectsPageInner() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [deleteAssets, setDeleteAssets] = useState(false);
  const [busyDelete, setBusyDelete] = useState(false);

  useEffect(() => {
    void apiRequest<Project[]>('/projects')
      .then(setProjects)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (q && !p.title.toLowerCase().includes(q)) return false;
      if (filter === 'active' && (p.stage === 'COMPLETED' || p.stage === 'PARTIAL_FAILED')) return false;
      if (filter === 'completed' && p.stage !== 'COMPLETED') return false;
      if (filter === 'failed' && p.stage !== 'PARTIAL_FAILED') return false;
      return true;
    });
  }, [projects, query, filter]);

  async function download(project: Project) {
    try {
      setDownloading(project.id);
      setError('');
      const res = await apiRequest<{ url: string | null }>(`/projects/${project.id}/url?kind=output`);
      if (!res.url) {
        setError('成片尚未生成，请稍后再试。');
        return;
      }
      const a = document.createElement('a');
      a.href = res.url;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDownloading(null);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusyDelete(true);
    setError('');
    try {
      const res = await apiRequest<{ success: boolean; deletedAssets: number; skippedAssets: number }>(
        `/projects/${deleting.id}?deleteAssets=${deleteAssets ? 'true' : 'false'}`,
        { method: 'DELETE' },
      );
      setProjects((prev) => prev.filter((p) => p.id !== deleting.id));
      const extra = deleteAssets
        ? `，同步删除 ${res.deletedAssets} 个素材${res.skippedAssets ? `（${res.skippedAssets} 个因被其它项目引用而保留）` : ''}`
        : '';
      setError('');
      setNotice(`✓ 项目「${deleting.title}」已删除${extra}。`);
      setDeleting(null);
      setDeleteAssets(false);
    } catch (e) {
      setError(`删除失败：${(e as Error).message}`);
    } finally {
      setBusyDelete(false);
    }
  }

  return (
    <main className="page">
      <div className="wrap">
        <section className="section" style={{ marginTop: 0 }}>
          <div className="row-between" style={{ marginBottom: 16 }}>
            <div>
              <h2 style={{ margin: 0 }}>我的项目</h2>
              <p className="sub" style={{ margin: 0 }}>共 {projects.length} 个项目 · 点击继续编辑或下载成片</p>
            </div>
            <a className="btn primary" href="/dashboard/workbench">+ 新建项目</a>
          </div>

          {error && (
            <div className="notice" style={{ background: '#fdecec', color: '#a12d2d', borderColor: '#f5c2c2', marginBottom: 16 }}>
              {error}
            </div>
          )}
          {notice && !error && (
            <div className="notice" style={{ background: '#e9f7ee', color: '#1d6b3a', borderColor: '#bfe3cc', marginBottom: 16 }}>
              {notice}
            </div>
          )}

          <div className="toolbar">
            <div className="search">
              <input
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索项目名称"
              />
            </div>
            <select className="select" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} style={{ maxWidth: 170 }}>
              <option value="all">全部状态</option>
              <option value="active">进行中</option>
              <option value="completed">已完成</option>
              <option value="failed">失败/异常</option>
            </select>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>项目</th><th>当前阶段</th><th>画幅</th>
                  <th>创建时间</th><th>更新时间</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)', padding: 32 }}>
                      {loading
                        ? '加载中…'
                        : projects.length === 0
                          ? '还没有项目，点击右上角「新建项目」开始'
                          : '没有符合条件的项目，试试调整搜索或筛选'}
                    </td>
                  </tr>
                )}
                {filtered.map((project) => (
                  <tr key={project.id}>
                    <td><strong>{project.title}</strong></td>
                    <td><span className={`status ${tone(project.stage)}`}>{stageLabel[project.stage] ?? project.stage}</span></td>
                    <td>{project.aspectRatio === 'RATIO_9_16' ? '竖屏 9:16' : '横屏 16:9'}</td>
                    <td>{new Date(project.createdAt).toLocaleString('zh-CN', { hour12: false })}</td>
                    <td>{new Date(project.updatedAt).toLocaleString('zh-CN', { hour12: false })}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <a className="btn ghost" href={`/dashboard/workbench?id=${project.id}`}>继续编辑</a>
                        {project.hasOutput && (
                          <button
                            className="btn"
                            type="button"
                            disabled={downloading === project.id}
                            onClick={() => void download(project)}
                          >
                            {downloading === project.id ? '获取中…' : '下载成片'}
                          </button>
                        )}
                        <button
                          className="btn danger"
                          type="button"
                          onClick={() => { setDeleting(project); setDeleteAssets(false); }}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {deleting && (
          <div className="modal-mask" onClick={() => !busyDelete && setDeleting(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h3>删除项目</h3>
              <p className="small muted">
                确认删除「{deleting.title}」吗？项目会进入 30 天可恢复的删除队列，期间不计入项目列表。
              </p>
              <label className="checkbox-line" style={{ margin: '16px 0' }}>
                <input type="checkbox" checked={deleteAssets} onChange={(e) => setDeleteAssets(e.target.checked)} />
                <span>同步删除素材库中该项目使用的素材</span>
              </label>
              {deleteAssets && (
                <div className="notice" style={{ background: '#fff8e6', color: '#8a6100', borderColor: '#f0dfa8', marginBottom: 12 }}>
                  只删除「仅被本项目使用」的素材；被其它项目共用的素材会自动保留，不会被误删。
                </div>
              )}
              <div className="row">
                <button className="btn" type="button" disabled={busyDelete} onClick={() => setDeleting(null)}>取消</button>
                <button className="btn danger" type="button" disabled={busyDelete} onClick={() => void confirmDelete()}>
                  {busyDelete ? '删除中…' : '确认删除'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default function ProjectsPage() {
  return <DashboardShell bare><ProjectsPageInner /></DashboardShell>;
}
