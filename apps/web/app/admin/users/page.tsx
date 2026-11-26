'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row, type RowAction } from '../_components/DataTable';
import Modal from '../_components/Modal';

function fmt(value: unknown) {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false });
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field" style={{ marginBottom: 10 }}>
      <label className="small muted" style={{ marginBottom: 4 }}>{label}</label>
      <div className="small">{children ?? '—'}</div>
    </div>
  );
}

const actions: RowAction[] = [
  {
    label: '停用',
    tone: 'danger',
    show: (row) => row.status === 'ACTIVE',
    confirm: '停用后该账号将无法登录，确认继续吗？',
    run: (row) => apiRequest(`/admin/users/${row.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'SUSPENDED' }) }),
  },
  {
    label: '启用',
    tone: 'primary',
    show: (row) => row.status !== 'ACTIVE',
    run: (row) => apiRequest(`/admin/users/${row.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'ACTIVE' }) }),
  },
];

export default function AdminUsersPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [detail, setDetail] = useState<Row | null>(null);
  const [audit, setAudit] = useState<Row[]>([]);
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [detailError, setDetailError] = useState('');
  const [creditForm, setCreditForm] = useState({ credits: '', reason: '' });
  const [creditBusy, setCreditBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [formOk, setFormOk] = useState('');

  function bump() {
    setRefreshKey((value) => value + 1);
  }

  async function loadAudit(id: string) {
    try {
      const res = await apiRequest<{ items?: Row[] }>(`/admin/users/${id}/audit?page=1&pageSize=20`);
      setAudit(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setAudit([]);
    }
  }

  async function openDetail(row: Row) {
    setDetail(null);
    setAudit([]);
    setFormError('');
    setFormOk('');
    setCreditForm({ credits: '', reason: '' });
    setDetailError('');
    setDetailState('loading');
    try {
      const res = await apiRequest<Row>(`/admin/users/${row.id}`);
      setDetail(res);
      setDetailState('idle');
      void loadAudit(row.id);
    } catch (err) {
      setDetailError((err as Error).message);
      setDetailState('error');
    }
  }

  async function refreshDetail() {
    if (!detail) return;
    try {
      const res = await apiRequest<Row>(`/admin/users/${detail.id}`);
      setDetail(res);
      void loadAudit(String(detail.id));
      bump();
    } catch {
      // 详情刷新失败时保留当前视图
    }
  }

  async function adjustCredits(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setFormError('');
    setFormOk('');
    const credits = Number(creditForm.credits);
    if (!Number.isInteger(credits) || credits === 0) {
      setFormError('积分必须是非零整数（可为负数）');
      return;
    }
    if (!creditForm.reason.trim()) {
      setFormError('调整原因必填');
      return;
    }
    setCreditBusy(true);
    try {
      const res = await apiRequest<{ available?: number }>(`/admin/users/${detail.id}/credits`, {
        method: 'POST',
        body: JSON.stringify({ credits, reason: creditForm.reason.trim() }),
      });
      setFormOk(`调整成功，当前可用积分：${Number(res?.available ?? 0).toLocaleString('zh-CN')}`);
      setCreditForm({ credits: '', reason: '' });
      await refreshDetail();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setCreditBusy(false);
    }
  }

  async function changeStatus(status: 'ACTIVE' | 'SUSPENDED') {
    if (!detail) return;
    setFormError('');
    setFormOk('');
    setCreditBusy(true);
    try {
      await apiRequest(`/admin/users/${detail.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFormOk(status === 'ACTIVE' ? '账号已启用' : '账号已暂停');
      await refreshDetail();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setCreditBusy(false);
    }
  }

  const columns: Column[] = [
    { key: 'email', label: '邮箱' },
    { key: 'displayName', label: '显示名称' },
    { key: 'role', label: '角色', render: (row) => <span className="badge">{row.role}</span> },
    {
      key: 'status',
      label: '状态',
      render: (row) => <span className={`badge ${row.status === 'ACTIVE' ? 'ok' : 'danger'}`}>{row.status === 'ACTIVE' ? '正常' : row.status ?? '—'}</span>,
    },
    {
      key: 'availableCredits',
      label: '可用积分',
      nowrap: true,
      render: (row) => Number(row.availableCredits ?? 0).toLocaleString('zh-CN'),
    },
    { key: 'createdAt', label: '注册时间', nowrap: true, render: (row) => row.createdAt ? new Date(row.createdAt).toLocaleDateString('zh-CN') : '—' },
    {
      key: 'ops',
      label: '操作',
      nowrap: true,
      render: (row) => (
        <div className="row-actions">
          <button className="mini-btn primary" type="button" onClick={() => openDetail(row)}>详情</button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="page-head">
        <h1>用户与权限</h1>
        <p>查看注册用户详情、启停账号，并对用户积分做人工调整（留痕）。</p>
      </div>

      <DataTable
        key={refreshKey}
        endpoint="/admin/users"
        columns={columns}
        actions={actions}
        searchPlaceholder="搜索邮箱或名称"
        statusOptions={[{ value: 'ACTIVE', label: '正常' }, { value: 'SUSPENDED', label: '已停用' }]}
        emptyText="暂无用户数据"
      />

      {detailState !== 'idle' && (
        <Modal title="用户详情" onClose={() => setDetail(null)} wide>
          {detailState === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载用户详情…</div>}
          {detailState === 'error' && <div className="error-box">加载失败：{detailError}</div>}
        </Modal>
      )}

      {detail && (
        <Modal title={`用户详情 · ${detail.email}`} onClose={() => setDetail(null)} wide>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px' }}><Item label="邮箱">{detail.email}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="显示名称">{detail.displayName}</Item></div>
            <div style={{ flex: '1 1 140px' }}><Item label="角色"><span className="badge">{detail.role}</span></Item></div>
            <div style={{ flex: '1 1 140px' }}>
              <Item label="状态">
                <span className={`badge ${detail.status === 'ACTIVE' ? 'ok' : 'danger'}`}>
                  {detail.status === 'ACTIVE' ? '正常' : detail.status === 'SUSPENDED' ? '已暂停' : detail.status}
                </span>
              </Item>
            </div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 180px' }}><Item label="工作区">{detail.workspace?.name || '—'}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="工作区 ID">{detail.workspace?.id || '—'}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="项目数">{Number(detail.projectCount ?? 0).toLocaleString('zh-CN')}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="订单数">{Number(detail.orderCount ?? 0).toLocaleString('zh-CN')}</Item></div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 160px' }}><Item label="订阅数">{Number(detail.subscriptionCount ?? 0).toLocaleString('zh-CN')}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="素材数">{Number(detail.assetCount ?? 0).toLocaleString('zh-CN')}</Item></div>
            <div style={{ flex: '1 1 200px' }}>
              <Item label="积分余额"><strong>{Number(detail.availableCredits ?? 0).toLocaleString('zh-CN')}</strong></Item>
            </div>
            <div style={{ flex: '1 1 200px' }}><Item label="最近登录">{fmt(detail.lastLoginAt)}</Item></div>
          </div>

          <div className="row-between" style={{ margin: '8px 0 12px' }}>
            <strong className="small">人工调整积分</strong>
            <div className="row" style={{ flex: '0 0 auto' }}>
              <button className="mini-btn" type="button" disabled={creditBusy} onClick={() => changeStatus(detail.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE')}>
                {detail.status === 'ACTIVE' ? '暂停账号' : '恢复账号'}
              </button>
            </div>
          </div>
          <form onSubmit={adjustCredits}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <input className="input" type="number" required value={creditForm.credits} onChange={(e) => setCreditForm({ ...creditForm, credits: e.target.value })} placeholder="积分增减，如 500 或 -500" />
              </div>
              <div className="field" style={{ flex: '2 1 260px' }}>
                <input className="input" required value={creditForm.reason} onChange={(e) => setCreditForm({ ...creditForm, reason: e.target.value })} placeholder="调整原因（必填）" />
              </div>
              <button className="btn primary" type="submit" disabled={creditBusy} style={{ flex: '0 0 auto' }}>
                {creditBusy ? '处理中…' : '确认调整'}
              </button>
            </div>
          </form>
          {formError && <div className="error-box">{formError}</div>}
          {formOk && <div className="notice">{formOk}</div>}

          <div className="row-between" style={{ margin: '16px 0 8px' }}>
            <strong className="small">操作审计</strong>
            <span className="small muted">最近 {audit.length} 条</span>
          </div>
          {audit.length === 0 ? (
            <div className="state-box">暂无该用户的操作记录</div>
          ) : (
            <div className="table-wrap table-scroll">
              <table>
                <thead>
                  <tr><th className="nowrap">时间</th><th>操作</th><th>目标</th><th>原因</th></tr>
                </thead>
                <tbody>
                  {audit.map((entry) => (
                    <tr key={String(entry.id)}>
                      <td className="small muted nowrap">{fmt(entry.createdAt)}</td>
                      <td className="small"><span className="badge gray">{entry.action}</span></td>
                      <td className="small">{entry.targetType} / {String(entry.targetId ?? '').slice(0, 12)}</td>
                      <td className="small muted">{entry.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn" type="button" onClick={() => setDetail(null)}>关闭</button>
          </div>
        </Modal>
      )}
    </>
  );
}
