'use client';

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { apiRequest } from '../../../lib/api';

export type Row = Record<string, any>;

export interface Column {
  key: string;
  label: string;
  render?: (row: Row) => ReactNode;
  nowrap?: boolean;
}

export interface FieldDef {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'textarea';
  required?: boolean;
  placeholder?: string;
}

export interface RowAction {
  label: string;
  run: (row: Row, values: Record<string, string>) => Promise<unknown> | unknown;
  tone?: 'primary' | 'danger' | '';
  show?: (row: Row) => boolean;
  confirm?: string;
  fields?: FieldDef[];
}

interface Props {
  endpoint: string;
  columns: Column[];
  actions?: RowAction[];
  pageSize?: number;
  searchPlaceholder?: string;
  statusOptions?: { value: string; label: string }[];
  emptyText?: string;
  /** 后端不支持 keyword 参数时设为 false，避免被 forbidNonWhitelisted 校验拒绝。 */
  supportsKeyword?: boolean;
}

interface TableData {
  items: Row[];
  total: number;
  page: number;
  pageSize: number;
}

function display(row: Row, key: string): string {
  const value = key.split('.').reduce<unknown>((acc, part) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[part];
    return undefined;
  }, row);
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'object') {
    const text = JSON.stringify(value);
    return text.length > 70 ? `${text.slice(0, 70)}…` : text;
  }
  return String(value);
}

export default function DataTable({
  endpoint,
  columns,
  actions = [],
  pageSize = 20,
  searchPlaceholder = '搜索…',
  statusOptions,
  emptyText = '暂无数据',
  supportsKeyword = true,
}: Props) {
  const [data, setData] = useState<TableData>({ items: [], total: 0, page: 1, pageSize });
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('');
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionOk, setActionOk] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [pending, setPending] = useState<{ action: RowAction; row: Row } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setState('loading');
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (supportsKeyword && keyword.trim()) query.set('keyword', keyword.trim());
    if (status) query.set('status', status);
    apiRequest<any>(`${endpoint}?${query.toString()}`)
      .then((res) => {
        const root = (res ?? {}) as Row;
        const list = Array.isArray(res)
          ? res
          : (root.items ?? root.data ?? root.rows ?? root.rules ?? root.settings ?? root.plans ?? root.models ?? root.blogs ?? root.users ?? root.orders ?? []);
        setData({
          items: Array.isArray(list) ? list : [],
          total: Number(root.total ?? (Array.isArray(list) ? list.length : 0)),
          page: Number(root.page ?? page),
          pageSize: Number(root.pageSize ?? pageSize),
        });
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [endpoint, page, pageSize, keyword, status, supportsKeyword]);

  useEffect(() => { load(); }, [load]);

  function openAction(action: RowAction, row: Row) {
    setActionError('');
    setActionOk('');
    if (action.fields?.length) {
      const initial: Record<string, string> = {};
      action.fields.forEach((field) => { initial[field.key] = ''; });
      setForm(initial);
      setPending({ action, row });
      return;
    }
    if (action.confirm && !window.confirm(action.confirm)) return;
    void execute(action, row, {});
  }

  async function execute(action: RowAction, row: Row, values: Record<string, string>) {
    const key = `${action.label}-${row.id ?? ''}`;
    setBusyKey(key);
    setActionError('');
    setActionOk('');
    try {
      await action.run(row, values);
      setActionOk(`「${action.label}」操作成功`);
      setPending(null);
      load();
    } catch (e) {
      setActionError(`「${action.label}」失败：${(e as Error).message}`);
      setPending(null);
    } finally {
      setBusyKey('');
    }
  }

  function submitForm(e: FormEvent) {
    e.preventDefault();
    if (!pending) return;
    void execute(pending.action, pending.row, form);
  }

  const totalPages = Math.max(1, Math.ceil(data.total / (data.pageSize || pageSize)));

  return (
    <>
      <div className="toolbar">
        {supportsKeyword && (
          <form className="search" onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }}>
            <input className="input" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder={searchPlaceholder} />
          </form>
        )}
        {statusOptions && (
          <select className="select" style={{ maxWidth: 180 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">全部状态</option>
            {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        )}
        <button className="btn" type="button" onClick={load}>刷新</button>
        <span className="small muted">共 {data.total} 条</span>
      </div>

      {actionError && <div className="error-box">{actionError}</div>}
      {actionOk && <div className="notice">{actionOk}</div>}

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载数据…</div>}
      {state === 'error' && (
        <div className="state-box">
          数据加载失败：{error}
          <div style={{ marginTop: 14 }}><button className="btn" type="button" onClick={load}>重试</button></div>
        </div>
      )}
      {state === 'ok' && data.items.length === 0 && <div className="state-box">{emptyText}</div>}

      {state === 'ok' && data.items.length > 0 && (
        <>
          <div className="table-wrap table-scroll">
            <table>
              <thead>
                <tr>
                  {columns.map((column) => <th key={column.key} className={column.nowrap ? 'nowrap' : ''}>{column.label}</th>)}
                  {actions.length > 0 && <th className="nowrap">操作</th>}
                </tr>
              </thead>
              <tbody>
                {data.items.map((row, index) => (
                  <tr key={String(row.id ?? row.key ?? index)}>
                    {columns.map((column) => (
                      <td key={column.key} className={column.nowrap ? 'small muted nowrap' : 'small'}>
                        {column.render ? column.render(row) : display(row, column.key)}
                      </td>
                    ))}
                    {actions.length > 0 && (
                      <td className="nowrap">
                        <div className="row-actions">
                          {actions
                            .filter((action) => !action.show || action.show(row))
                            .map((action) => (
                              <button
                                key={action.label}
                                className={`mini-btn ${action.tone === 'primary' ? 'primary' : action.tone === 'danger' ? 'danger' : ''}`}
                                type="button"
                                disabled={busyKey === `${action.label}-${row.id ?? ''}`}
                                onClick={() => openAction(action, row)}
                              >
                                {busyKey === `${action.label}-${row.id ?? ''}` ? '处理中' : action.label}
                              </button>
                            ))}
                        </div>
                      </td>
                    )}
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

      {pending && (
        <div className="modal-mask" onClick={() => setPending(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{pending.action.label}</h3>
            <form onSubmit={submitForm}>
              {pending.action.fields?.map((field) => (
                <div className="field" key={field.key}>
                  <label>{field.label}</label>
                  {field.type === 'textarea' ? (
                    <textarea
                      className="textarea"
                      style={{ minHeight: 96 }}
                      required={field.required}
                      placeholder={field.placeholder}
                      value={form[field.key] ?? ''}
                      onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
                    />
                  ) : (
                    <input
                      className="input"
                      type={field.type ?? 'text'}
                      required={field.required}
                      placeholder={field.placeholder}
                      value={form[field.key] ?? ''}
                      onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
                    />
                  )}
                </div>
              ))}
              {actionError && <div className="error-box">{actionError}</div>}
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn" type="button" onClick={() => setPending(null)}>取消</button>
                <button className="btn primary" type="submit">确认提交</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
