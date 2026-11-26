'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';

type RuleRow = { key: string; value: Record<string, unknown>; version?: number; updatedAt?: string };
type OperationKey =
  | 'ARTICLE_ANALYZE' | 'SCRIPT_GENERATE' | 'STORYBOARD_PLAN' | 'TTS_PREVIEW'
  | 'TTS_FULL_PER_1000_CHARS' | 'TTS_FULL_MINIMUM' | 'SKILL_RUN' | 'BROLL_PROCESS'
  | 'VIDEO_GENERATE_5S_720P' | 'RENDER_PER_MINUTE' | 'RENDER_MINIMUM';

const DEFAULT_RULES = {
  currencyPerCreditCny: 0.01,
  operations: {
    ARTICLE_ANALYZE: 20, SCRIPT_GENERATE: 50, STORYBOARD_PLAN: 80, TTS_PREVIEW: 5,
    TTS_FULL_PER_1000_CHARS: 20, TTS_FULL_MINIMUM: 10, SKILL_RUN: 30, BROLL_PROCESS: 10,
    VIDEO_GENERATE_5S_720P: 150, RENDER_PER_MINUTE: 30, RENDER_MINIMUM: 30,
  } as Record<OperationKey, number>,
  failurePolicy: {
    platformFault: 'NO_CHARGE',
    userInputCausesProviderCharge: 'CHARGE_ACTUAL',
    providerStateUnknown: 'HOLD_RESERVATION',
  } as Record<string, string>,
};

const OP_GROUPS: Array<{ title: string; items: Array<{ key: OperationKey; label: string; hint: string }> }> = [
  {
    title: '内容生成',
    items: [
      { key: 'ARTICLE_ANALYZE', label: '文章解析', hint: '每次导入文章' },
      { key: 'SCRIPT_GENERATE', label: '生成口播稿', hint: '每次生成' },
      { key: 'STORYBOARD_PLAN', label: '生成分镜', hint: '每次生成' },
    ],
  },
  {
    title: '配音',
    items: [
      { key: 'TTS_PREVIEW', label: '音色试听', hint: '每次试听' },
      { key: 'TTS_FULL_MINIMUM', label: '完整配音起步价', hint: '最低扣费' },
      { key: 'TTS_FULL_PER_1000_CHARS', label: '每千字配音', hint: '按字数累加' },
    ],
  },
  {
    title: '画面与合成',
    items: [
      { key: 'SKILL_RUN', label: '单镜 Skill 渲染', hint: '每次执行' },
      { key: 'BROLL_PROCESS', label: '素材处理', hint: '每次处理' },
      { key: 'VIDEO_GENERATE_5S_720P', label: 'AI 视频 5 秒', hint: '720P 基准' },
      { key: 'RENDER_PER_MINUTE', label: '成片合成每分钟', hint: '向上取整' },
      { key: 'RENDER_MINIMUM', label: '成片合成起步价', hint: '最低扣费' },
    ],
  },
];

export default function AdminCreditsPage() {
  const [loading, setLoading] = useState(true);
  const [ruleKey, setRuleKey] = useState('credits.rules');
  const [currency, setCurrency] = useState(String(DEFAULT_RULES.currencyPerCreditCny));
  const [operations, setOperations] = useState<Record<OperationKey, number>>(DEFAULT_RULES.operations);
  const [policy, setPolicy] = useState<Record<string, string>>(DEFAULT_RULES.failurePolicy);
  const [version, setVersion] = useState<number | undefined>();
  const [updatedAt, setUpdatedAt] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiRequest<RuleRow[]>('/admin/credit-rules')
      .then((rows) => {
        const row = Array.isArray(rows) ? rows[0] : undefined;
        if (!row) return;
        const value = row.value ?? {};
        setRuleKey(row.key);
        setVersion(row.version);
        setUpdatedAt(row.updatedAt ?? '');
        const storedOps = (value.operations ?? {}) as Record<string, unknown>;
        const nextOps = { ...DEFAULT_RULES.operations };
        for (const key of Object.keys(nextOps) as OperationKey[]) {
          const n = Number(storedOps[key]);
          if (Number.isFinite(n)) nextOps[key] = n;
        }
        setOperations(nextOps);
        const storedPolicy = (value.failurePolicy ?? {}) as Record<string, unknown>;
        const nextPolicy = { ...DEFAULT_RULES.failurePolicy };
        for (const key of Object.keys(nextPolicy)) {
          if (typeof storedPolicy[key] === 'string') nextPolicy[key] = storedPolicy[key] as string;
        }
        setPolicy(nextPolicy);
        if (Number.isFinite(Number(value.currencyPerCreditCny))) {
          setCurrency(String(value.currencyPerCreditCny));
        }
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setSaving(true);
    const value = {
      currencyPerCreditCny: Number(currency),
      operations,
      failurePolicy: policy,
    };
    if (!Number.isFinite(value.currencyPerCreditCny) || value.currencyPerCreditCny <= 0) {
      setError('积分折合人民币单价必须大于 0');
      setSaving(false);
      return;
    }
    try {
      await apiRequest(`/admin/credit-rules/${encodeURIComponent(ruleKey)}`, {
        method: 'PUT',
        body: JSON.stringify({ value }),
      });
      setNotice('积分规则已保存，下一次任务定价立即生效。');
      setVersion((v) => (v ?? 0) + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>积分规则</h1>
          <p>配置每项任务单价与失败退费策略。保存后下一次任务创建即按新价格扣费，无需重启。</p>
        </div>
        <div className="small muted">
          当前版本 v{version ?? 1}
          {updatedAt && ` · ${new Date(updatedAt).toLocaleString('zh-CN', { hour12: false })}`}
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      {loading && <div className="state-box loading">正在加载积分规则…</div>}

      {!loading && (
        <form className="form-stack" onSubmit={submit}>
          <section className="section">
            <h2>基础换算</h2>
            <div className="panel form-stack">
              <div className="field" style={{ maxWidth: 320 }}>
                <label>1 积分折合人民币（元）</label>
                <input className="input" type="number" step="0.001" min="0.001" required value={currency} onChange={(e) => setCurrency(e.target.value)} />
                <div className="hint">用于套餐与积分包的定价参考，不直接改变已售订单。</div>
              </div>
            </div>
          </section>

          {OP_GROUPS.map((group) => (
            <section className="section" key={group.title}>
              <h2>{group.title}</h2>
              <div className="panel op-grid">
                {group.items.map((item) => (
                  <label className="op-item" key={item.key}>
                    <span>{item.label}<small>{item.hint}</small></span>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      required
                      value={operations[item.key]}
                      onChange={(e) => setOperations({ ...operations, [item.key]: Number(e.target.value) })}
                    />
                  </label>
                ))}
              </div>
            </section>
          ))}

          <section className="section">
            <h2>失败退费策略</h2>
            <div className="panel form-stack">
              <div className="field">
                <label>平台故障</label>
                <select className="select" value={policy.platformFault} onChange={(e) => setPolicy({ ...policy, platformFault: e.target.value })}>
                  <option value="NO_CHARGE">不扣费（退还预占）</option>
                  <option value="CHARGE_ACTUAL">按实际消耗扣费</option>
                </select>
              </div>
              <div className="field">
                <label>用户输入导致供应商计费</label>
                <select className="select" value={policy.userInputCausesProviderCharge} onChange={(e) => setPolicy({ ...policy, userInputCausesProviderCharge: e.target.value })}>
                  <option value="CHARGE_ACTUAL">按实际消耗扣费</option>
                  <option value="NO_CHARGE">不扣费</option>
                </select>
              </div>
              <div className="field">
                <label>供应商状态未知</label>
                <select className="select" value={policy.providerStateUnknown} onChange={(e) => setPolicy({ ...policy, providerStateUnknown: e.target.value })}>
                  <option value="HOLD_RESERVATION">保留预占，等确认</option>
                  <option value="NO_CHARGE">先退还预占</option>
                </select>
              </div>
            </div>
          </section>

          <div className="row">
            <button className="btn primary" type="submit" disabled={saving}>{saving ? '保存中…' : '保存积分规则'}</button>
          </div>
        </form>
      )}
    </>
  );
}
