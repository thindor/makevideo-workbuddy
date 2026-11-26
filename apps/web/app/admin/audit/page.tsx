'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';

interface AuditRow {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  requestId?: string | null;
  createdAt: string;
}

interface AuditResult {
  items: AuditRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages?: number;
}

type Filters = { action: string; targetType: string; actorId: string };
const emptyFilters: Filters = { action: '', targetType: '', actorId: '' };

function fmtDate(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}

function shortJson(value: unknown) {
  if (value === undefined || value === null) return '—';
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

export default function AdminAuditPage() {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [applied, setApplied] = useState<Filters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setState('loading');
    setError('');
    const query = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (applied.action.trim()) query.set('action', applied.action.trim());
    if (applied.targetType.trim()) query.set('targetType', applied.targetType.trim());
    if (applied.actorId.trim()) query.set('actorId', applied.actorId.trim());
    apiRequest<AuditResult>(`/admin/audit-logs?${query.toString()}`)
      .then((res) => {
        setResult(res);
        setState('ok');
      })
      .catch((err: Error) => {
        setError(err.message);
        setState('error');
      });
  }, [applied, page]);

  useEffect(() => { load(); }, [load]);

  function apply(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied({ ...filters });
  }

  function reset() {
    setFilters(emptyFilters);
    setApplied(emptyFilters);
    setPage(1);
  }

  const items = result?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((result?.total ?? 0) / (result?.pageSize || 20)));

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>审计日志</h1>
          <p>查询所有管理员操作留痕，支持按操作类型、目标类型与操作者筛选。</p>
        </div>
        <button className="btn" type="button" onClick={load}>刷新</button>
      </div>

      <form className="toolbar" onSubmit={apply}>
        <input className="input" style={{ maxWidth: 200 }} value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })} placeholder="操作 action，如 ORDER_REFUNDED" />
        <input className="input" style={{ maxWidth: 180 }} value={filters.targetType} onChange={(e) => setFilters({ ...filters, targetType: e.target.value })} placeholder="目标类型，如 Order" />
        <input className="input" style={{ maxWidth: 220 }} value={filters.actorId} onChange={(e) => setFilters({ ...filters, actorId: e.target.value })} placeholder="操作者 ID" />
        <button className="btn primary" type="submit">查询</button>
        <button className="btn" type="button" onClick={reset}>重置</button>
        <span className="small muted">共 {result?.total ?? 0} 条</span>
      </form>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载审计日志…</div>}
      {state === 'error' && (
        <div className="state-box">
          日志加载失败：{error}
          <div style={{ marginTop: 14 }}><button className="btn" type="button" onClick={load}>重试</button></div>
        </div>
      )}
      {state === 'ok' && items.length === 0 && <div className="state-box">暂无审计日志</div>}

      {state === 'ok' && items.length > 0 && (
        <>
          <div className="table-wrap table-scroll">
            <table>
              <thead>
                <tr>
                  <th className="nowrap">时间</th>
                  <th className="nowrap">操作者</th>
                  <th>操作</th>
                  <th>目标</th>
                  <th>变更摘要</th>
                  <th>原因</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.id}>
                    <td className="small muted nowrap">{fmtDate(row.createdAt)}</td>
                    <td className="small muted nowrap">
                      {row.actorId ? <span title={row.actorId}>{row.actorId.slice(0, 10)}…</span> : '系统'}
                      {row.actorRole ? <div className="small muted">{row.actorRole}</div> : null}
                    </td>
                    <td className="small"><span className="badge">{row.action}</span></td>
                    <td className="small">{row.targetType} / <span title={row.targetId}>{row.targetId.slice(0, 12)}…</span></td>
                    <td className="small muted" title={`前：${shortJson(row.before)}\n后：${shortJson(row.after)}`}>
                      前：{shortJson(row.before)}<br />后：{shortJson(row.after)}
                    </td>
                    <td className="small muted">{row.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="pagination">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
              <span className="small muted">第 {page} / {totalPages} 页</span>
              <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          )}
        </>
      )}
    </>
  );
}
