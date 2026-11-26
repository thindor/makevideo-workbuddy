'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';

type ShotRow = {
  ordinal: number; scriptText: string; startMs: number; endMs: number;
  confirmed: boolean; skillCode: string | null; sourceReference: string | null;
};
type MediaRow = {
  id: string; name?: string; objectKey: string; url: string | null;
  version?: number; durationMs?: number; sizeBytes?: number; mimeType?: string; createdAt: string;
};
type TaskRow = {
  id: string; type: string; status: string; errorCode: string | null; errorMessage: string | null;
  creditsReserved: number; creditsSettled: number; createdAt: string;
};
type ProjectRow = {
  id: string; title: string; ownerEmail: string | null; stage: string;
  articleTitle: string | null; shotCount: number; confirmedShots: number;
  taskCount: number; failedTasks: number; createdAt: string; updatedAt: string;
};
type ProjectDetail = {
  project: Record<string, any>;
  stats: Record<string, number>;
  shots: ShotRow[];
  scripts: Array<{ id: string; version: number; mode: string; preview: string; createdAt: string }>;
  audios: MediaRow[];
  assets: MediaRow[];
  tasks: TaskRow[];
};
type ProjectList = { items: ProjectRow[]; total: number; page: number; pageSize: number };
type DetailTab = 'shots' | 'tasks' | 'assets' | 'audios';

const STAGE_LABEL: Record<string, string> = {
  DRAFT: '草稿', SCRIPT: '口播稿', AUDIO: '配音', STORYBOARD: '分镜',
  RENDERING: '合成中', COMPLETED: '已完成', EXPORTED: '已导出',
};
const STAGE_TONE: Record<string, string> = {
  DRAFT: 'gray', SCRIPT: 'wait', AUDIO: 'wait', STORYBOARD: '',
  RENDERING: 'wait', COMPLETED: 'ok', EXPORTED: 'ok',
};

function fmtDate(value: unknown) {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}
function fmtShort(value: unknown) {
  const text = fmtDate(value);
  return text === '—' ? text : text.slice(5);
}
function fmtSize(bytes: number) {
  if (!bytes) return '—';
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
}
function fmtSec(ms: number) {
  return ms ? `${(ms / 1000).toFixed(1)}s` : '—';
}
function stageBadge(stage: string) {
  return <span className={`badge ${STAGE_TONE[stage] ?? 'gray'}`}>{STAGE_LABEL[stage] ?? stage}</span>;
}
function pctOf(row: Pick<ProjectRow, 'shotCount' | 'confirmedShots'>) {
  const total = Number(row.shotCount) || 0;
  const confirmed = Number(row.confirmedShots) || 0;
  return { total, confirmed, pct: total ? Math.min(100, Math.round((confirmed / total) * 100)) : 0 };
}

function ProjectCard({ row, onOpen }: { row: ProjectRow; onOpen: (id: string) => void }) {
  const progress = pctOf(row);
  const owner = String(row.ownerEmail || '?');
  return (
    <button className="pm-card" type="button" onClick={() => onOpen(String(row.id))}>
      <div className="pm-card-top">
        <div className="pm-identity">
          <span className="pm-avatar">{owner.slice(0, 1).toUpperCase()}</span>
          <div className="pm-identity-text">
            <span className="pm-title">{row.title}</span>
            <span className="pm-sub">{owner}</span>
          </div>
        </div>
        {stageBadge(String(row.stage))}
      </div>
      <div className="pm-source">{row.articleTitle ? `来源 · ${row.articleTitle}` : '手动输入'}</div>
      <div className="pm-progress-head">
        <span>分镜确认</span>
        <span>{progress.confirmed}/{progress.total}</span>
      </div>
      <div className="pm-progress"><i style={{ width: `${progress.pct}%` }} /></div>
      <div className="pm-card-foot">
        <span>任务 {row.taskCount} 次{Number(row.failedTasks) > 0 && <em> · {row.failedTasks} 失败</em>}</span>
        <span>{fmtShort(row.updatedAt)}</span>
        <span className="pm-open">查看详情 →</span>
      </div>
    </button>
  );
}

function ProjectDetailModal({ detail, onClose }: { detail: ProjectDetail; onClose: () => void }) {
  const [tab, setTab] = useState<DetailTab>('shots');
  const project = detail.project ?? {};
  const stats = detail.stats ?? {};
  const progress = pctOf({
    shotCount: Number(stats.shots ?? 0),
    confirmedShots: Number(stats.confirmedShots ?? 0),
  });
  const tabs: Array<{ key: DetailTab; label: string; count: number }> = [
    { key: 'shots', label: '分镜', count: detail.shots?.length ?? 0 },
    { key: 'tasks', label: '任务', count: detail.tasks?.length ?? 0 },
    { key: 'assets', label: '产出文件', count: detail.assets?.length ?? 0 },
    { key: 'audios', label: '配音', count: detail.audios?.length ?? 0 },
  ];

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal pm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pm-detail-head">
          <div>
            <div className="pm-kicker">项目详情</div>
            <h3>{String(project.title ?? '未命名项目')}</h3>
            <div className="pm-sub">{project.ownerEmail ?? '—'} · 更新于 {fmtDate(project.updatedAt)}</div>
          </div>
          <div className="pm-head-actions">
            {stageBadge(String(project.stage ?? 'DRAFT'))}
            <button className="mini-btn" type="button" onClick={onClose}>关闭</button>
          </div>
        </div>

        <div className="pm-kpis">
          {[
            { label: '分镜', value: `${progress.confirmed}/${progress.total}`, sub: `已确认 ${progress.pct}%` },
            { label: '口播稿', value: String(stats.scripts ?? 0), sub: '版本数' },
            { label: '配音', value: String(stats.audios ?? 0), sub: '版本数' },
            { label: '任务失败', value: String(stats.failedTasks ?? 0), sub: `共 ${stats.tasks ?? 0} 次任务` },
          ].map((item) => (
            <div className="pm-kpi" key={item.label}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
              <small>{item.sub}</small>
            </div>
          ))}
        </div>

        <div className="pm-info">
          {[
            ['当前阶段', STAGE_LABEL[String(project.stage)] ?? String(project.stage ?? '—')],
            ['画幅 / 语言', `${project.aspectRatio ?? '—'} · ${project.language ?? '—'}`],
            ['锁定模型', `${project.textModelCode || '—'} / ${project.ttsModelCode || '—'}`],
            ['来源文章', project.articleTitle || '手动输入'],
            ['创建时间', fmtDate(project.createdAt)],
            ['更新时间', fmtDate(project.updatedAt)],
          ].map(([label, value]) => (
            <div className="pm-info-item" key={String(label)}>
              <span>{label}</span>
              <strong title={String(value)}>{value}</strong>
            </div>
          ))}
        </div>

        <div className="pm-tabs">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              className={tab === item.key ? 'active' : ''}
              onClick={() => setTab(item.key)}
            >
              {item.label}<span>{item.count}</span>
            </button>
          ))}
        </div>

        <div className="pm-tab-body">
          {tab === 'shots' && (
            <div className="pm-table-wrap">
              <table>
                <thead><tr><th>#</th><th>技能</th><th>时间</th><th>状态</th><th>口播内容</th></tr></thead>
                <tbody>
                  {detail.shots.length === 0 && <tr><td colSpan={5} className="small muted center">暂无分镜</td></tr>}
                  {detail.shots.map((shot) => (
                    <tr key={shot.ordinal}>
                      <td className="small muted">{shot.ordinal}</td>
                      <td className="xsmall">{shot.skillCode || '—'}</td>
                      <td className="xsmall muted">{fmtSec(shot.startMs)} → {fmtSec(shot.endMs)}</td>
                      <td><span className={`badge ${shot.confirmed ? 'ok' : 'gray'}`}>{shot.confirmed ? '已确认' : '待确认'}</span></td>
                      <td className="small">{shot.scriptText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'tasks' && (
            <div className="pm-table-wrap">
              <table>
                <thead><tr><th>类型</th><th>状态</th><th>积分</th><th>时间</th><th>错误</th></tr></thead>
                <tbody>
                  {detail.tasks.length === 0 && <tr><td colSpan={5} className="small muted center">暂无任务</td></tr>}
                  {detail.tasks.map((task) => (
                    <tr key={task.id}>
                      <td className="xsmall">{task.type}</td>
                      <td className="xsmall"><span className={`badge ${task.status === 'FAILED' ? 'danger' : task.status === 'SUCCEEDED' ? 'ok' : 'gray'}`}>{task.status}</span></td>
                      <td className="xsmall">{task.creditsReserved}/{task.creditsSettled}</td>
                      <td className="xsmall muted">{fmtDate(task.createdAt)}</td>
                      <td className="xsmall muted">{(task.errorCode || task.errorMessage || '—').slice(0, 80)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'assets' && (
            <div className="pm-file-list">
              {detail.assets.length === 0 && <div className="pm-empty">暂无产出文件</div>}
              {detail.assets.map((asset) => (
                <div className="pm-file" key={asset.id}>
                  <span className="pm-file-ico">▤</span>
                  <div className="pm-file-main">
                    <strong>{asset.name || asset.objectKey}</strong>
                    <small>{fmtSize(asset.sizeBytes ?? 0)} · {asset.mimeType || '文件'}</small>
                  </div>
                  {asset.url
                    ? <a className="btn tiny" href={asset.url} target="_blank" rel="noreferrer">打开 / 下载</a>
                    : <span className="xsmall muted">地址不可用</span>}
                </div>
              ))}
            </div>
          )}
          {tab === 'audios' && (
            <div className="pm-file-list">
              {detail.audios.length === 0 && <div className="pm-empty">暂无配音</div>}
              {detail.audios.map((audio) => (
                <div className="pm-file" key={audio.id}>
                  <span className="pm-file-ico">♫</span>
                  <div className="pm-file-main">
                    <strong>配音 v{audio.version ?? 1}</strong>
                    <small>{fmtSec(audio.durationMs ?? 0)}</small>
                  </div>
                  {audio.url
                    ? <audio controls src={audio.url} style={{ height: 34, maxWidth: 320 }} />
                    : <span className="xsmall muted">播放地址不可用</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AdminProjectsPage() {
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [stage, setStage] = useState('');
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const pageSize = 12;

  const load = useCallback(() => {
    setState('loading');
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (keyword) query.set('keyword', keyword);
    if (stage) query.set('stage', stage);
    apiRequest<ProjectList>(`/admin/projects?${query.toString()}`)
      .then((res) => {
        setRows(Array.isArray(res?.items) ? res.items : []);
        setTotal(Number(res?.total ?? 0));
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [page, keyword, stage]);

  useEffect(() => { load(); }, [load]);

  async function openProject(id: string) {
    setDetailLoading(true);
    setDetailError('');
    setDetail(null);
    try {
      setDetail(await apiRequest<ProjectDetail>(`/admin/projects/${encodeURIComponent(id)}`));
    } catch (err) {
      setDetailError((err as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const done = rows.filter((row) => ['COMPLETED', 'EXPORTED'].includes(String(row.stage))).length;
  const running = rows.filter((row) => ['SCRIPT', 'AUDIO', 'STORYBOARD', 'RENDERING'].includes(String(row.stage))).length;
  const failed = rows.reduce((sum, row) => sum + (Number(row.failedTasks) || 0), 0);

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>项目监控</h1>
          <p>查看全部用户的项目进度、分镜确认、任务执行与产出文件。点卡片打开详情。</p>
        </div>
        <span className="small muted">数据来自业务库 · 共 {total} 个项目</span>
      </div>

      <div className="pm-summary">
        {[
          { label: '本页项目', value: rows.length, sub: '当前筛选结果', tone: 'primary' },
          { label: '制作中', value: running, sub: '本页进行中', tone: 'wait' },
          { label: '已完成', value: done, sub: '本页已交付', tone: 'ok' },
          { label: '失败任务', value: failed, sub: '本页累计', tone: 'danger' },
        ].map((item) => (
          <div className={`pm-summary-item ${item.tone}`} key={item.label}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
            <small>{item.sub}</small>
          </div>
        ))}
      </div>

      <div className="toolbar pm-toolbar">
        <form className="search" onSubmit={(e) => { e.preventDefault(); setPage(1); setKeyword(keywordInput.trim()); }}>
          <input
            className="input"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            placeholder="搜索项目标题、用户邮箱或文章标题"
          />
        </form>
        <select className="select" style={{ maxWidth: 160 }} value={stage} onChange={(e) => { setPage(1); setStage(e.target.value); }}>
          <option value="">全部阶段</option>
          {Object.entries(STAGE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button className="btn" type="button" onClick={load}>刷新</button>
        <span className="small muted">第 {page} / {totalPages} 页</span>
      </div>

      {error && <div className="error-box">{error}</div>}
      {detailLoading && <div className="state-box loading"><i className="spin" /> 正在加载项目详情…</div>}
      {detailError && <div className="error-box">详情加载失败：{detailError}</div>}

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载项目列表…</div>}
      {state === 'error' && <div className="state-box">列表加载失败：{error}<div style={{ marginTop: 14 }}><button className="btn" type="button" onClick={load}>重试</button></div></div>}
      {state === 'ok' && rows.length === 0 && <div className="state-box">没有符合条件的项目</div>}
      {state === 'ok' && rows.length > 0 && (
        <div className="pm-grid">
          {rows.map((row) => <ProjectCard key={row.id} row={row} onOpen={(id) => { void openProject(id); }} />)}
        </div>
      )}

      {totalPages > 1 && (
        <div className="pagination">
          <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>上一页</button>
          <span className="small muted">第 {page} / {totalPages} 页</span>
          <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页</button>
        </div>
      )}

      {detail && <ProjectDetailModal detail={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
