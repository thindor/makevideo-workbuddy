'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row } from '../_components/DataTable';
import Modal from '../_components/Modal';

const ROLES = [
  { value: 'SUPER_ADMIN', label: '超级管理员' },
  { value: 'OPS_ADMIN', label: '运营管理员' },
  { value: 'AUDITOR', label: '审计员' },
];
const STATUSES = [
  { value: 'ACTIVE', label: '正常' },
  { value: 'SUSPENDED', label: '已暂停' },
  { value: 'DISABLED', label: '已禁用' },
];

function roleLabel(value: string) {
  return ROLES.find((item) => item.value === value)?.label ?? value ?? '—';
}
function statusLabel(value: string) {
  return STATUSES.find((item) => item.value === value)?.label ?? value ?? '—';
}
function statusTone(value: string) {
  return value === 'ACTIVE' ? 'ok' : value === 'DISABLED' ? 'danger' : 'wait';
}

type CreateForm = { email: string; password: string; role: string; displayName: string };
type EditForm = { role: string; displayName: string; status: string };

const emptyCreate: CreateForm = { email: '', password: '', role: 'OPS_ADMIN', displayName: '' };
const emptyEdit: EditForm = { role: 'OPS_ADMIN', displayName: '', status: 'ACTIVE' };

export default function AdminAdminsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [removing, setRemoving] = useState<Row | null>(null);
  const [createForm, setCreateForm] = useState<CreateForm>(emptyCreate);
  const [editForm, setEditForm] = useState<EditForm>(emptyEdit);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function bump() {
    setRefreshKey((value) => value + 1);
  }
  function openEdit(row: Row) {
    setError('');
    setEditForm({
      role: String(row.role ?? 'OPS_ADMIN'),
      displayName: String(row.displayName ?? ''),
      status: String(row.status ?? 'ACTIVE'),
    });
    setEditing(row);
  }
  function openCreate() {
    setError('');
    setCreateForm(emptyCreate);
    setCreating(true);
  }

  async function submitCreate(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/admin/admins', {
        method: 'POST',
        body: JSON.stringify({
          email: createForm.email.trim(),
          password: createForm.password,
          role: createForm.role,
          ...(createForm.displayName.trim() ? { displayName: createForm.displayName.trim() } : {}),
        }),
      });
      setCreating(false);
      bump();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError('');
    setBusy(true);
    try {
      await apiRequest(`/admin/admins/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          role: editForm.role,
          displayName: editForm.displayName.trim(),
          status: editForm.status,
        }),
      });
      setEditing(null);
      bump();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    setError('');
    setBusy(true);
    try {
      await apiRequest(`/admin/admins/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      bump();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const columns: Column[] = [
    { key: 'email', label: '邮箱' },
    { key: 'displayName', label: '显示名称', render: (row) => row.displayName || '—' },
    { key: 'role', label: '角色', render: (row) => <span className="badge">{roleLabel(row.role)}</span> },
    { key: 'status', label: '状态', render: (row) => <span className={`badge ${statusTone(row.status)}`}>{statusLabel(row.status)}</span> },
    { key: 'lastLoginAt', label: '最近登录', nowrap: true, render: (row) => row.lastLoginAt ? new Date(row.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '—' },
    { key: 'createdAt', label: '创建时间', nowrap: true, render: (row) => row.createdAt ? new Date(row.createdAt).toLocaleDateString('zh-CN') : '—' },
    {
      key: 'ops',
      label: '操作',
      nowrap: true,
      render: (row) => (
        <div className="row-actions">
          <button className="mini-btn" type="button" onClick={() => openEdit(row)}>编辑</button>
          <button className="mini-btn danger" type="button" onClick={() => { setError(''); setRemoving(row); }}>停用</button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>管理员账号</h1>
          <p>创建与维护后台管理员账号，调整角色和启用状态。停用为软删除，账号仍保留在数据库中。</p>
        </div>
        <button className="btn primary" type="button" onClick={openCreate}>新建管理员</button>
      </div>

      {error && !creating && !editing && !removing && <div className="error-box">{error}</div>}

      <DataTable
        key={refreshKey}
        endpoint="/admin/admins"
        columns={columns}
        searchPlaceholder="搜索邮箱或显示名称"
        emptyText="暂无管理员账号"
      />

      {creating && (
        <Modal title="新建管理员" onClose={() => setCreating(false)}>
          <form onSubmit={submitCreate}>
            <div className="field">
              <label>邮箱</label>
              <input className="input" type="email" required value={createForm.email} onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} placeholder="admin@example.com" />
            </div>
            <div className="field">
              <label>初始密码（至少 8 位）</label>
              <input className="input" type="password" required minLength={8} value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} placeholder="至少 8 位" />
            </div>
            <div className="field">
              <label>角色</label>
              <select className="select" value={createForm.role} onChange={(e) => setCreateForm({ ...createForm, role: e.target.value })}>
                {ROLES.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label>显示名称</label>
              <input className="input" value={createForm.displayName} onChange={(e) => setCreateForm({ ...createForm, displayName: e.target.value })} placeholder="选填" />
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setCreating(false)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : '创建'}</button>
            </div>
          </form>
        </Modal>
      )}

      {editing && (
        <Modal title={`编辑管理员 · ${editing.email}`} onClose={() => setEditing(null)}>
          <form onSubmit={submitEdit}>
            <div className="field">
              <label>角色</label>
              <select className="select" value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}>
                {ROLES.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label>显示名称</label>
              <input className="input" value={editForm.displayName} onChange={(e) => setEditForm({ ...editForm, displayName: e.target.value })} />
            </div>
            <div className="field">
              <label>状态</label>
              <select className="select" value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                {STATUSES.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
              </select>
              <div className="hint">不能降级或停用最后一个处于启用状态的超级管理员。</div>
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setEditing(null)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : '保存'}</button>
            </div>
          </form>
        </Modal>
      )}

      {removing && (
        <Modal title="停用管理员" onClose={() => setRemoving(null)}>
          <p>确认停用管理员 <strong>{removing.email}</strong> 吗？停用后该账号将无法登录，操作会写入审计日志。</p>
          {error && <div className="error-box">{error}</div>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" type="button" onClick={() => setRemoving(null)}>取消</button>
            <button className="btn primary" type="button" onClick={confirmRemove} disabled={busy}>{busy ? '处理中…' : '确认停用'}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
