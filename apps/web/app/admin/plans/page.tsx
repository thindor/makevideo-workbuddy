'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type RowAction } from '../_components/DataTable';
import Modal from '../_components/Modal';

function buildColumns(onEdit: (row: any) => void): Column[] {
  return [
    { key: 'code', label: '编码', nowrap: true },
    {
      key: 'name',
      label: '套餐名称',
      render: (row) => (
        <button className="link" type="button" onClick={() => onEdit(row)}>{row.name}</button>
      ),
    },
    { key: 'version', label: '版本', nowrap: true, render: (row) => `v${row.version ?? 1}` },
    {
      key: 'status',
      label: '状态',
      render: (row) => {
        const tone = row.status === 'PUBLISHED' ? 'ok' : row.status === 'RETIRED' ? 'gray' : 'wait';
        const labels: Record<string, string> = { PUBLISHED: '已发布', DRAFT: '草稿', RETIRED: '已停用' };
        return <span className={`badge ${tone}`}>{labels[String(row.status)] ?? row.status}</span>;
      },
    },
    { key: 'tiers', label: '积分档位', render: (row) => Array.isArray(row.tiers) ? `${row.tiers.length} 个档位` : '—' },
    { key: 'publishedAt', label: '发布时间', nowrap: true, render: (row) => row.publishedAt ? new Date(row.publishedAt).toLocaleDateString('zh-CN') : '—' },
  ];
}

const actions: RowAction[] = [
  {
    label: '发布',
    tone: 'primary',
    show: (row) => row.status !== 'PUBLISHED',
    confirm: '发布后该套餐将出现在官网定价页，需确保恰好一个默认档位且价格随积分递增，确认继续吗？',
    run: (row) => apiRequest(`/admin/plans/${row.id}/publish`, { method: 'POST', body: JSON.stringify({}) }),
  },
  {
    label: '停用',
    tone: 'danger',
    show: (row) => row.status === 'PUBLISHED',
    confirm: '停用后新用户将无法购买该套餐，确认继续吗？',
    run: (row) => apiRequest(`/admin/plans/${row.id}/retire`, { method: 'POST', body: JSON.stringify({}) }),
  },
];

type TierForm = {
  code: string;
  monthlyCredits: string;
  isDefault: boolean;
  monthly: string;
  quarterly: string;
  yearly: string;
};
type PlanForm = { code: string; name: string; tiers: TierForm[] };

function newTier(isDefault: boolean): TierForm {
  return { code: '', monthlyCredits: '', isDefault, monthly: '', quarterly: '', yearly: '' };
}
const emptyPlan: PlanForm = { code: '', name: '', tiers: [newTier(true)] };

function toInt(value: string, label: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} 必须是非负整数`);
  }
  return Number(trimmed);
}

export default function AdminPlansPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PlanForm>(emptyPlan);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function openCreate() {
    setForm(emptyPlan);
    setError('');
    setEditingId(null);
    setCreating(true);
  }

  function openEdit(row: any) {
    const str = (value: unknown) => (value === undefined || value === null ? '' : String(value));
    setForm({
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      tiers: (Array.isArray(row.tiers) ? row.tiers : []).map((tier: any) => ({
        code: String(tier.code ?? ''),
        monthlyCredits: str(tier.monthlyCredits),
        isDefault: Boolean(tier.isDefault),
        monthly: str(tier.prices?.MONTHLY),
        quarterly: str(tier.prices?.QUARTERLY),
        yearly: str(tier.prices?.YEARLY),
      })),
    });
    setError('');
    setEditingId(String(row.id ?? ''));
    setCreating(true);
  }

  function patchTier(index: number, patch: Partial<TierForm>) {
    setForm((current) => ({
      ...current,
      tiers: current.tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)),
    }));
  }

  function toggleDefault(index: number) {
    setForm((current) => ({
      ...current,
      tiers: current.tiers.map((tier, i) => ({ ...tier, isDefault: i === index })),
    }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const tiers = form.tiers.map((tier, index) => {
        const code = tier.code.trim();
        if (!code) throw new Error(`第 ${index + 1} 个档位的 code 不能为空`);
        return {
          code,
          monthlyCredits: toInt(tier.monthlyCredits, `档位 ${code} 的月积分`),
          isDefault: tier.isDefault,
          prices: {
            MONTHLY: toInt(tier.monthly, `档位 ${code} 的月付价格`),
            QUARTERLY: toInt(tier.quarterly, `档位 ${code} 的季付价格`),
            YEARLY: toInt(tier.yearly, `档位 ${code} 的年付价格`),
          },
        };
      });
      if (tiers.length === 0) throw new Error('套餐至少需要一个积分档位');
      if (new Set(tiers.map((tier) => tier.code)).size !== tiers.length) {
        throw new Error('积分档位 code 不能重复');
      }
      if (tiers.filter((tier) => tier.isDefault).length !== 1) {
        throw new Error('套餐必须且只能有一个默认档位');
      }
      setBusy(true);
      if (editingId) {
        await apiRequest(`/admin/plans/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: form.name.trim(), tierDefaults: tiers }),
        });
      } else {
        await apiRequest('/admin/plans', {
          method: 'POST',
          body: JSON.stringify({ code: form.code.trim(), name: form.name.trim(), tierDefaults: tiers }),
        });
      }
      setCreating(false);
      setEditingId(null);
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
          <h1>套餐与积分档位</h1>
          <p>点击套餐名称即可修改。修改会自动生成新版本并发布，历史订单与已购套餐维持原价格、原积分不变。</p>
        </div>
        <div className="row" style={{ flex: '0 0 auto' }}>
          <a className="btn" href="/admin/credit-packs">积分包管理</a>
          <button className="btn primary" type="button" onClick={openCreate}>新建套餐</button>
        </div>
      </div>

      <DataTable
        key={refreshKey}
        endpoint="/admin/plans"
        columns={buildColumns(openEdit)}
        actions={actions}
        supportsKeyword={false}
        searchPlaceholder="搜索套餐名称或编码"
        emptyText="暂无套餐数据"
      />

      {creating && (
        <Modal title={editingId ? '修改套餐（保存后自动发布新版本）' : '新建套餐'} onClose={() => setCreating(false)} wide>
          <form onSubmit={submit}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label>套餐 code</label>
                <input className="input" required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="例如 pro" />
              </div>
              <div className="field" style={{ flex: '1 1 240px' }}>
                <label>套餐名称</label>
                <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如 专业版" />
              </div>
            </div>

            <div className="row-between" style={{ margin: '6px 0 12px' }}>
              <strong>积分档位</strong>
              <button
                className="mini-btn"
                type="button"
                onClick={() => setForm((current) => ({ ...current, tiers: [...current.tiers, newTier(false)] }))}
              >
                + 添加档位
              </button>
            </div>

            {form.tiers.map((tier, index) => (
              <div className="panel" key={index} style={{ marginBottom: 12, padding: 16 }}>
                <div className="row-between" style={{ marginBottom: 10 }}>
                  <span className="small muted">档位 {index + 1}</span>
                  <div className="row" style={{ flex: '0 0 auto' }}>
                    <label style={{ display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
                      <input type="checkbox" checked={tier.isDefault} onChange={() => toggleDefault(index)} /> 默认档位
                    </label>
                    {form.tiers.length > 1 && (
                      <button
                        className="mini-btn danger"
                        type="button"
                        onClick={() => setForm((current) => ({ ...current, tiers: current.tiers.filter((_, i) => i !== index) }))}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: '1 1 140px' }}>
                    <label>档位 code</label>
                    <input className="input" required value={tier.code} onChange={(e) => patchTier(index, { code: e.target.value })} placeholder="例如 basic" />
                  </div>
                  <div className="field" style={{ flex: '1 1 140px' }}>
                    <label>每月积分</label>
                    <input className="input" type="number" min={0} required value={tier.monthlyCredits} onChange={(e) => patchTier(index, { monthlyCredits: e.target.value })} placeholder="1000" />
                  </div>
                </div>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <div className="field" style={{ flex: '1 1 120px' }}>
                    <label>月付（分）</label>
                    <input className="input" type="number" min={0} required value={tier.monthly} onChange={(e) => patchTier(index, { monthly: e.target.value })} placeholder="0" />
                  </div>
                  <div className="field" style={{ flex: '1 1 120px' }}>
                    <label>季付（分）</label>
                    <input className="input" type="number" min={0} required value={tier.quarterly} onChange={(e) => patchTier(index, { quarterly: e.target.value })} placeholder="0" />
                  </div>
                  <div className="field" style={{ flex: '1 1 120px' }}>
                    <label>年付（分）</label>
                    <input className="input" type="number" min={0} required value={tier.yearly} onChange={(e) => patchTier(index, { yearly: e.target.value })} placeholder="0" />
                  </div>
                </div>
              </div>
            ))}

            <div className="notice" style={{ marginBottom: 14 }}>
              价格单位为分（¥ = 分 / 100）。发布时要求各档位月积分互不相同、价格随积分严格递增，且恰好一个默认档位。
              {editingId && ' 保存后将发布新版本，旧版本仅保留给历史订单与订阅，不影响已购买用户。'}
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setCreating(false)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : editingId ? '保存并发布新版本' : '创建草稿'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
