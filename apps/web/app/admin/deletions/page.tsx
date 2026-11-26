'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column } from '../_components/DataTable';
import Modal from '../_components/Modal';

const STATUS_LABELS: Record<string, string> = {
  PENDING: '待执行',
  RUNNING: '执行中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};
const STATUS_TONES: Record<string, string> = {
  PENDING: 'wait',
  RUNNING: 'wait',
  COMPLETED: 'ok',
  CANCELLED: 'gray',
};

const columns: Column[] = [
  { key: 'id', label: '任务 ID', nowrap: true, render: (row) => String(row.id ?? '').slice(0, 12) },
  { key: 'targetType', label: '目标类型', render: (row) => <span className="badge gray">{row.targetType}</span> },
  { key: 'targetId', label: '目标 ID', render: (row) => String(row.targetId ?? '').slice(0, 16) },
  { key: 'workspaceId', label: '工作区 ID', render: (row) => String(row.workspaceId ?? '').slice(0, 16) },
  {
    key: 'status',
    label: '状态',
    render: (row) => <span className={`badge ${STATUS_TONES[row.status] ?? 'gray'}`}>{STATUS_LABELS[row.status] ?? row.status ?? '—'}</span>,
  },
  {
    key: 'scheduledAt',
    label: '计划执行',
    nowrap: true,
    render: (row) => row.scheduledAt ? new Date(row.scheduledAt).toLocaleString('zh-CN', { hour12: false }) : '—',
  },
  {
    key: 'completedAt',
    label: '完成时间',
    nowrap: true,
    render: (row) => row.completedAt ? new Date(row.completedAt).toLocaleString('zh-CN', { hour12: false }) : '—',
  },
  {
    key: 'createdAt',
    label: '创建时间',
    nowrap: true,
    render: (row) => row.createdAt ? new Date(row.createdAt).toLocaleDateString('zh-CN') : '—',
  },
];

type DeletionForm = { targetType: string; targetId: string; workspaceId: string };
const emptyForm: DeletionForm = { targetType: '', targetId: '', workspaceId: '' };

export default function AdminDeletionsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<DeletionForm>(emptyForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function openCreate() {
    setForm(emptyForm);
    setError('');
    setCreating(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/admin/deletions', {
        method: 'POST',
        body: JSON.stringify({
          targetType: form.targetType.trim(),
          targetId: form.targetId.trim(),
          workspaceId: form.workspaceId.trim(),
        }),
      });
      setCreating(false);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>数据删除任务</h1>
          <p>登记需要删除的数据对象。任务创建后按计划时间执行（默认 30 天后），并记录审计日志。</p>
        </div>
        <button className="btn primary" type="button" onClick={openCreate}>新建删除任务</button>
      </div>

      <div className="notice">请确认工作区 ID 与目标对象信息准确无误，删除任务会影响对应业务数据。</div>

      <DataTable
        key={refreshKey}
        endpoint="/admin/deletions"
        columns={columns}
        searchPlaceholder="搜索目标 ID 或工作区 ID"
        statusOptions={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
        emptyText="暂无删除任务"
      />

      {creating && (
        <Modal title="新建删除任务" onClose={() => setCreating(false)}>
          <form onSubmit={submit}>
            <div className="field">
              <label>目标类型</label>
              <input className="input" required value={form.targetType} onChange={(e) => setForm({ ...form, targetType: e.target.value })} placeholder="例如 Project / Asset" />
            </div>
            <div className="field">
              <label>目标 ID</label>
              <input className="input" required value={form.targetId} onChange={(e) => setForm({ ...form, targetId: e.target.value })} placeholder="待删除对象的 ID" />
            </div>
            <div className="field">
              <label>工作区 ID</label>
              <input className="input" required value={form.workspaceId} onChange={(e) => setForm({ ...form, workspaceId: e.target.value })} placeholder="所属工作区 ID" />
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setCreating(false)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : '创建'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
