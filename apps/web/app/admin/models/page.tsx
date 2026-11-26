'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row, type RowAction } from '../_components/DataTable';
import Modal from '../_components/Modal';

const KIND_LABELS: Record<string, string> = { TEXT: '文本模型', TTS: '配音模型', VIDEO: '视频模型' };
type TestResult = { ok: boolean; error?: string; model: string };

const statusActions: RowAction[] = [
  {
    label: '停用',
    tone: 'danger',
    show: (row) => row.status === 'ENABLED',
    run: (row) => apiRequest(`/admin/models/${row.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'DISABLED' }) }),
  },
  {
    label: '启用',
    tone: 'primary',
    show: (row) => row.status !== 'ENABLED',
    run: (row) => apiRequest(`/admin/models/${row.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'ENABLED' }) }),
  },
];

type ModelForm = {
  id?: string;
  kind: string;
  code: string;
  name: string;
  modelId: string;
  capabilities: string;
  costConfig: string;
  apiKeyRef: string;
  weight: string;
};
const emptyForm: ModelForm = {
  kind: 'TEXT', code: '', name: '', modelId: '', capabilities: '{}', costConfig: '{}', apiKeyRef: '', weight: '1',
};

function parseObject(text: string, label: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象');
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(`${label} 解析失败：${(err as Error).message}`);
  }
}

export default function AdminModelsPage() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [editing, setEditing] = useState<ModelForm | null>(null);
  const [form, setForm] = useState<ModelForm>(emptyForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState('');
  const [affinityEnabled, setAffinityEnabled] = useState(true);
  const [savingAffinity, setSavingAffinity] = useState(false);

  useEffect(() => {
    apiRequest<{ affinityEnabled: boolean }>('/admin/models/routing')
      .then((res) => setAffinityEnabled(res.affinityEnabled !== false))
      .catch(() => undefined);
  }, []);

  function openCreate() {
    setForm(emptyForm);
    setError('');
    setEditing(emptyForm);
  }

  function openEdit(row: Row) {
    setForm({
      id: String(row.id),
      kind: String(row.kind ?? 'TEXT'),
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      modelId: String(row.modelId ?? ''),
      capabilities: JSON.stringify(row.capabilities ?? {}, null, 2),
      costConfig: JSON.stringify(row.costConfig ?? {}, null, 2),
      apiKeyRef: String(row.secretRef ?? ''),
      weight: String(row.weight ?? 1),
    });
    setError('');
    setEditing({ id: String(row.id) } as ModelForm);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    let capabilities: Record<string, unknown>;
    let costConfig: Record<string, unknown>;
    try {
      capabilities = parseObject(form.capabilities, 'capabilities');
      costConfig = parseObject(form.costConfig, 'costConfig');
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setBusy(true);
    const payload = {
      kind: form.kind,
      code: form.code.trim(),
      name: form.name.trim(),
      modelId: form.modelId.trim(),
      capabilities,
      costConfig,
      apiKeyRef: form.apiKeyRef.trim(),
      weight: Number(form.weight) || 1,
    };
    try {
      if (form.id) {
        await apiRequest(`/admin/models/${form.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      } else {
        await apiRequest('/admin/models', { method: 'POST', body: JSON.stringify(payload) });
      }
      setEditing(null);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function testModel(row: Row) {
    setTesting(String(row.id));
    setTestResult(null);
    try {
      const res = await apiRequest<{ ok: boolean; error?: string }>(`/admin/models/${row.id}/test`, {
        method: 'POST', body: JSON.stringify({}),
      });
      setTestResult({ ok: res.ok === true, error: res.error, model: `${row.name} (${row.modelId})` });
    } catch (err) {
      setTestResult({ ok: false, error: (err as Error).message, model: `${row.name} (${row.modelId})` });
    } finally {
      setTesting('');
      setRefreshKey((value) => value + 1);
    }
  }

  async function toggleAffinity() {
    setSavingAffinity(true);
    try {
      const res = await apiRequest<{ affinityEnabled: boolean }>('/admin/models/routing', {
        method: 'PUT',
        body: JSON.stringify({ affinityEnabled: !affinityEnabled }),
      });
      setAffinityEnabled(res.affinityEnabled);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingAffinity(false);
    }
  }

  const columns: Column[] = [
    { key: 'code', label: '编码', nowrap: true },
    { key: 'name', label: '名称' },
    { key: 'kind', label: '类型', render: (row) => <span className="badge gray">{KIND_LABELS[row.kind] ?? row.kind}</span> },
    { key: 'modelId', label: '模型 ID', nowrap: true },
    {
      key: 'weight',
      label: '权重',
      nowrap: true,
      render: (row) => <span className="badge">{row.weight ?? 1}</span>,
    },
    { key: 'version', label: '版本', nowrap: true, render: (row) => `v${row.version ?? 1}` },
    {
      key: 'status',
      label: '状态',
      render: (row) => (
        <span className={`badge ${row.status === 'ENABLED' ? 'ok' : row.status === 'TESTING' ? 'wait' : 'gray'}`}>
          {row.status === 'ENABLED' ? '已启用' : row.status === 'TESTING' ? '测试中' : row.status === 'DISABLED' ? '已停用' : row.status}
        </span>
      ),
    },
    {
      key: 'testedAt',
      label: '最近测试',
      nowrap: true,
      render: (row) => row.testedAt ? new Date(row.testedAt).toLocaleString('zh-CN', { hour12: false }) : '未测试',
    },
    {
      key: 'ops',
      label: '操作',
      nowrap: true,
      render: (row) => (
        <div className="row-actions">
          <button className="mini-btn primary" type="button" onClick={() => openEdit(row)}>编辑</button>
          <button className="mini-btn" type="button" disabled={testing === String(row.id)} onClick={() => testModel(row)}>
            {testing === String(row.id) ? '测试中…' : '测试'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>模型配置</h1>
          <p>编辑模型参数与调用权重；只有启用的模型会参与分流，同一类型按权重分配调用比例。</p>
        </div>
        <button className="btn primary" type="button" onClick={openCreate}>新建模型</button>
      </div>

      <div className="panel row-between" style={{ padding: '14px 18px', marginBottom: 16 }}>
        <div>
          <strong>模型亲和性</strong>
          <div className="small muted">开启后，同一个视频项目从首次调用起锁定同一个模型，避免中途换模型导致风格断裂。</div>
        </div>
        <button className={`btn ${affinityEnabled ? 'primary' : ''}`} type="button" disabled={savingAffinity} onClick={() => void toggleAffinity()}>
          {savingAffinity ? '保存中…' : affinityEnabled ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}
        </button>
      </div>

      {error && <div className="error-box">{error}</div>}

      <DataTable
        key={refreshKey}
        endpoint="/admin/models"
        columns={columns}
        actions={statusActions}
        supportsKeyword={false}
        searchPlaceholder="搜索模型名称或编码"
        emptyText="暂无模型配置"
      />

      {editing && (
        <Modal title={form.id ? '编辑模型' : '新建模型'} onClose={() => setEditing(null)} wide>
          <form onSubmit={submit}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label>模型类型</label>
                <select className="select" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                  {Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div className="field" style={{ flex: '1 1 180px' }}>
                <label>编码</label>
                <input className="input" required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="例如 deepseek-chat" />
              </div>
              <div className="field" style={{ flex: '1 1 180px' }}>
                <label>名称</label>
                <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '2 1 260px' }}>
                <label>模型 ID</label>
                <input className="input" required value={form.modelId} onChange={(e) => setForm({ ...form, modelId: e.target.value })} />
              </div>
              <div className="field" style={{ flex: '1 1 120px' }}>
                <label>调用权重（1-1000）</label>
                <input className="input" type="number" min="1" max="1000" required value={form.weight} onChange={(e) => setForm({ ...form, weight: e.target.value })} />
                <div className="hint">权重越高，被抽中的比例越大。</div>
              </div>
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 240px' }}>
                <label>能力配置（JSON 对象，可含 baseUrl）</label>
                <textarea className="textarea" style={{ minHeight: 100 }} value={form.capabilities} onChange={(e) => setForm({ ...form, capabilities: e.target.value })} />
              </div>
              <div className="field" style={{ flex: '1 1 240px' }}>
                <label>成本配置（JSON 对象）</label>
                <textarea className="textarea" style={{ minHeight: 100 }} value={form.costConfig} onChange={(e) => setForm({ ...form, costConfig: e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label>API Key 引用</label>
              <input className="input" value={form.apiKeyRef} onChange={(e) => setForm({ ...form, apiKeyRef: e.target.value })} placeholder="例如 DEEPSEEK_API_KEY（仅环境变量名）" />
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setEditing(null)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : form.id ? '保存修改' : '创建'}</button>
            </div>
          </form>
        </Modal>
      )}

      {testResult && (
        <Modal title="连通性测试结果" onClose={() => setTestResult(null)}>
          <p className="small muted" style={{ marginTop: 0 }}>{testResult.model}</p>
          {testResult.ok ? <div className="notice">测试通过：模型连接正常。</div>
            : <div className="error-box">测试失败：{testResult.error || '未知错误'}</div>}
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn" type="button" onClick={() => setTestResult(null)}>关闭</button>
          </div>
        </Modal>
      )}
    </>
  );
}
