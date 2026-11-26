'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row } from '../_components/DataTable';
import Modal from '../_components/Modal';

type PackForm = { code: string; credits: string; priceCny: string; status: string };
const emptyForm: PackForm = { code: '', credits: '', priceCny: '', status: 'ENABLED' };

function statusBadge(status: string) {
  const tone = status === 'ENABLED' ? 'ok' : status === 'DISABLED' ? 'danger' : 'wait';
  const label = status === 'ENABLED' ? '启用' : status === 'DISABLED' ? '停用' : status;
  return <span className={`badge ${tone}`}>{label}</span>;
}

export default function AdminCreditPacksPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [editing, setEditing] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<Row | null>(null);
  const [form, setForm] = useState<PackForm>(emptyForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function openCreate() {
    setForm(emptyForm);
    setError('');
    setCreating(true);
  }
  function openEdit(row: Row) {
    setForm({
      code: String(row.code ?? ''),
      credits: String(row.credits ?? ''),
      priceCny: String(row.priceCny ?? ''),
      status: String(row.status ?? 'ENABLED'),
    });
    setError('');
    setEditing(row);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = {
        code: form.code.trim(),
        credits: Number(form.credits),
        priceCny: Number(form.priceCny),
        status: form.status,
      };
      if (!Number.isInteger(body.credits) || body.credits < 1) throw new Error('积分数量必须是大于等于 1 的整数');
      if (!Number.isInteger(body.priceCny) || body.priceCny < 0) throw new Error('价格必须是非负整数');
      if (editing) {
        await apiRequest(`/admin/credit-packs/${editing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      } else {
        await apiRequest('/admin/credit-packs', { method: 'POST', body: JSON.stringify(body) });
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

  async function confirmRemove() {
    if (!removing) return;
    setError('');
    setBusy(true);
    try {
      await apiRequest(`/admin/credit-packs/${removing.id}`, { method: 'DELETE' });
      setRemoving(null);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const columns: Column[] = [
    { key: 'code', label: '编码', nowrap: true },
    { key: 'credits', label: '积分数', nowrap: true, render: (row) => Number(row.credits ?? 0).toLocaleString('zh-CN') },
    { key: 'priceCny', label: '售价', nowrap: true, render: (row) => `¥${(Number(row.priceCny) / 100).toLocaleString('zh-CN')}` },
    { key: 'status', label: '状态', render: (row) => statusBadge(String(row.status)) },
    {
      key: 'updatedAt',
      label: '更新时间',
      nowrap: true,
      render: (row) => row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '—',
    },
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
          <h1>积分包</h1>
          <p>管理用户可单独购买的积分包。价格为分，停用为软删除。</p>
        </div>
        <button className="btn primary" type="button" onClick={openCreate}>新建积分包</button>
      </div>

      {error && !creating && !editing && !removing && <div className="error-box">{error}</div>}

      <DataTable
        key={refreshKey}
        endpoint="/admin/credit-packs"
        columns={columns}
        supportsKeyword={false}
        searchPlaceholder="搜索积分包编码"
        emptyText="暂无积分包"
      />

      {(creating || editing) && (
        <Modal title={editing ? `编辑积分包 · ${editing.code}` : '新建积分包'} onClose={() => { setCreating(false); setEditing(null); }}>
          <form onSubmit={submit}>
            <div className="field">
              <label>编码</label>
              <input className="input" required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="例如 pack-1000" />
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label>积分数</label>
                <input className="input" type="number" min={1} required value={form.credits} onChange={(e) => setForm({ ...form, credits: e.target.value })} placeholder="1000" />
              </div>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label>售价（分）</label>
                <input className="input" type="number" min={0} required value={form.priceCny} onChange={(e) => setForm({ ...form, priceCny: e.target.value })} placeholder="9900" />
                <div className="hint">9900 分 = ¥99.00</div>
              </div>
              <div className="field" style={{ flex: '1 1 140px' }}>
                <label>状态</label>
                <select className="select" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  <option value="ENABLED">启用</option>
                  <option value="DISABLED">停用</option>
                </select>
              </div>
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => { setCreating(false); setEditing(null); }}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : '保存'}</button>
            </div>
          </form>
        </Modal>
      )}

      {removing && (
        <Modal title="停用积分包" onClose={() => setRemoving(null)}>
          <p>确认停用积分包 <strong>{removing.code}</strong> 吗？停用后用户将无法购买。</p>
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
