'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';
import {
  PayOrderModal,
  ProviderPicker,
  PROVIDER_LABEL,
  yuan,
  type Order,
  type PayProvider,
} from '../_components/PaymentFlow';

interface Grant {
  id: string;
  monthIndex: number;
  credits: number;
  batchId?: string;
  expiresAt: string;
  createdAt: string;
}
interface Subscription {
  id: string;
  planName?: string;
  plan?: { id?: string; name?: string; code?: string };
  creditTier?: { id?: string; code?: string; monthlyCredits?: number };
  monthlyCredits: number;
  period: string;
  status: string;
  startedAt: string;
  expiresAt: string;
  nextGrantAt?: string | null;
  grants?: Grant[];
  orders?: { id: string; orderNo?: string; amountCny?: number; status?: string; createdAt?: string }[];
}
interface UpgradeInfo {
  available: boolean;
  reason?: string;
  hint?: string;
  current?: { planName?: string; tierId?: string; monthlyCredits?: number; period?: string; expiresAt?: string };
}
interface Tier {
  id: string;
  monthlyCredits: number;
  prices: Partial<Record<string, number>>;
}
interface Plan {
  id: string;
  code?: string;
  name: string;
  tiers: Tier[];
}
interface Quote {
  quoteToken: string;
  planName?: string;
  monthlyCredits?: number;
  amountCny?: number;
}

const PERIOD: Record<string, string> = { MONTHLY: '月付', QUARTERLY: '季付', YEARLY: '年付' };
const PERIOD_MONTHS: Record<string, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };
const STATUS: Record<string, { label: string; tone: string }> = {
  ACTIVE: { label: '生效中', tone: 'ok' },
  PENDING: { label: '待生效', tone: 'wait' },
  EXPIRED: { label: '已过期', tone: 'gray' },
  CANCELLED: { label: '已取消', tone: 'danger' },
};

function fmtDate(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}
function fmtDay(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('zh-CN');
}
function addMonthsClamped(date: Date, months: number) {
  const result = new Date(date.getTime());
  const day = result.getDate();
  result.setMonth(result.getMonth() + months, 1);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}
function daysBetween(start: Date, end: Date) {
  return Math.max(0, Math.ceil((end.getTime() - start.getTime()) / 86_400_000));
}
/** 与服务端一致的补差估算：按当前账期剩余自然日占比折算。 */
function estimateDiff(targetPrice: number, currentPrice: number, sub: Subscription) {
  const months = PERIOD_MONTHS[sub.period] ?? 1;
  const start = new Date(sub.startedAt);
  if (Number.isNaN(start.getTime()) || !months) return null;
  const end = addMonthsClamped(start, months);
  const total = Math.max(1, daysBetween(start, end));
  const remaining = Math.max(0, daysBetween(new Date(), end));
  return Math.round(((targetPrice - currentPrice) * remaining) / total);
}

function SubscriptionContent() {
  const [sub, setSub] = useState<Subscription | null>(null);
  const [upgrade, setUpgrade] = useState<UpgradeInfo | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [targetTierId, setTargetTierId] = useState('');
  const [provider, setProvider] = useState<PayProvider>('ALIPAY');
  const [submitting, setSubmitting] = useState(false);
  const [upgradeError, setUpgradeError] = useState('');
  const [order, setOrder] = useState<Order | null>(null);

  const reload = useCallback(() => {
    setState('loading');
    Promise.all([
      apiRequest<Subscription | null>('/subscriptions/current'),
      apiRequest<Plan[]>('/catalog/plans').catch(() => [] as Plan[]),
    ])
      .then(async ([current, catalog]) => {
        const value = current ?? null;
        setSub(value);
        setPlans(Array.isArray(catalog) ? catalog : []);
        setState('ok');
        setUpgrade(null);
        if (value?.id) {
          try {
            const info = await apiRequest<UpgradeInfo>(`/subscriptions/${value.id}/upgrade-quote`, { method: 'POST', body: JSON.stringify({}) });
            setUpgrade(info);
          } catch {
            setUpgrade({ available: false, reason: '暂时无法获取升级报价，可前往定价页重新选购。' });
          }
        }
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const planName = sub?.planName ?? sub?.plan?.name ?? '当前套餐';
  const grants = sub?.grants ?? [];
  const period = sub?.period ?? 'MONTHLY';
  const currentTierId = upgrade?.current?.tierId ?? sub?.creditTier?.id;
  const allTiers = plans.flatMap((p) => p.tiers.map((tier) => ({ plan: p, tier, price: Number(tier.prices?.[period] ?? 0) })));
  const currentPrice = allTiers.find((x) => x.tier.id === currentTierId)?.price ?? 0;
  const currentCredits = Number(upgrade?.current?.monthlyCredits ?? sub?.monthlyCredits ?? 0);
  const options = !sub ? [] : allTiers
    .filter((x) => x.tier.monthlyCredits > currentCredits && x.price > currentPrice)
    .map((x) => ({ ...x, diff: estimateDiff(x.price, currentPrice, sub) }));

  function openUpgrade() {
    setTargetTierId(options[0]?.tier.id ?? '');
    setProvider('ALIPAY');
    setUpgradeError('');
    setOrder(null);
    setUpgradeOpen(true);
  }

  async function submitUpgrade() {
    if (!sub || !targetTierId || submitting) return;
    setSubmitting(true);
    setUpgradeError('');
    try {
      const quote = await apiRequest<Quote>('/subscriptions/quote', {
        method: 'POST',
        body: JSON.stringify({ tierId: targetTierId, period: sub.period }),
      });
      const created = await apiRequest<Order>(`/subscriptions/${sub.id}/upgrade`, {
        method: 'POST',
        body: JSON.stringify({ tierId: targetTierId, quoteToken: quote.quoteToken, provider }),
      });
      setOrder(created);
    } catch (e) {
      setUpgradeError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>我的订阅</h1>
          <p>每月积分自动发放，未使用部分在月末清零，不累计到下月。</p>
        </div>
        <div className="row">
          {upgrade?.available && sub && <button className="btn" type="button" onClick={openUpgrade}>立即升级</button>}
          <a className="btn primary" href="/pricing">续费 / 升级</a>
        </div>
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载订阅信息…</div>}
      {state === 'error' && <div className="error-box">订阅信息加载失败：{error}。请确认已登录，或稍后重试。</div>}

      {state === 'ok' && !sub && (
        <div className="state-box">
          <h3 style={{ margin: '0 0 8px' }}>还没有有效订阅</h3>
          <p>开通套餐后，每月会自动获得积分；积分包仅对有效订阅用户开放。</p>
          <div style={{ marginTop: 16 }}><a className="btn primary grad-bg" href="/pricing">查看套餐</a></div>
        </div>
      )}

      {state === 'ok' && sub && (
        <>
          <div className="grid cols-3" style={{ marginBottom: 28 }}>
            <div className="stat-card accent">
              <div className="label">当前套餐</div>
              <div className="value" style={{ fontSize: 24 }}>{planName}</div>
              <div className="sub">{sub.plan?.code ?? sub.creditTier?.code ?? ''} · {PERIOD[sub.period] ?? sub.period}</div>
            </div>
            <div className="stat-card">
              <div className="label">每月发放积分</div>
              <div className="value">{Number(sub.monthlyCredits).toLocaleString('zh-CN')}</div>
              <div className="sub">逐月发放，月末清零</div>
            </div>
            <div className="stat-card">
              <div className="label">订阅状态</div>
              <div className="value" style={{ fontSize: 24 }}>
                <span className={`badge ${STATUS[sub.status]?.tone ?? 'gray'}`}>{STATUS[sub.status]?.label ?? sub.status}</span>
              </div>
              <div className="sub">到期时间 {fmtDay(sub.expiresAt)}</div>
            </div>
          </div>

          <section className="section" style={{ marginTop: 0 }}>
            <div className="card">
              <h3>订阅详情</h3>
              <div className="table-wrap" style={{ border: 0 }}>
                <table>
                  <tbody>
                    <tr><th style={{ width: 160 }}>开通时间</th><td>{fmtDate(sub.startedAt)}</td></tr>
                    <tr><th>当前周期结束</th><td>{fmtDate(sub.expiresAt)}</td></tr>
                    <tr><th>下次发放</th><td>{sub.nextGrantAt ? fmtDate(sub.nextGrantAt) : '按账期自动发放'}</td></tr>
                    <tr><th>已发放次数</th><td>{grants.length} 次</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section className="section">
            <h2>每月发放记录</h2>
            <p className="sub">每一笔发放都对应一个积分批次，按到期时间优先扣减。</p>
            {grants.length === 0 ? (
              <div className="state-box">暂无发放记录，首个账期到账后会显示在这里。</div>
            ) : (
              <div className="table-wrap table-scroll">
                <table>
                  <thead><tr><th>账期</th><th>发放积分</th><th>到账时间</th><th>批次到期</th><th>批次编号</th></tr></thead>
                  <tbody>
                    {grants.map((grant) => (
                      <tr key={grant.id}>
                        <td>第 {grant.monthIndex} 期</td>
                        <td style={{ fontWeight: 600 }}>{Number(grant.credits).toLocaleString('zh-CN')}</td>
                        <td className="small muted nowrap">{fmtDate(grant.createdAt)}</td>
                        <td className="small muted nowrap">{fmtDay(grant.expiresAt)}</td>
                        <td className="small muted">{grant.batchId ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="section">
            <div className="card">
              <div className="row-between">
                <h3 style={{ margin: 0 }}>升级说明</h3>
                {upgrade?.available && <button className="btn primary" type="button" onClick={openUpgrade}>选择升级档位</button>}
              </div>
              <p style={{ marginTop: 10 }}>{upgrade?.hint ?? '可升级到更高积分档位；补差按当前账期剩余自然日计算，不支持降级。'}</p>
              <p className="small muted" style={{ marginTop: 8 }}>
                升级仅调整后续账期的每月发放档位；当前套餐已发放的积分与余额照常使用至到期。如需更换套餐周期，请前往定价页新购。
              </p>
              {upgrade && !upgrade.available && (
                <p className="small muted" style={{ marginTop: 8 }}>{upgrade.reason ?? '当前没有可升级的有效订阅。'}</p>
              )}
              <div style={{ marginTop: 14 }}><a className="btn" href="/pricing">查看全部套餐 / 续费</a></div>
            </div>
          </section>
        </>
      )}

      {upgradeOpen && order && (
        <PayOrderModal
          order={order}
          onClose={() => { setUpgradeOpen(false); setOrder(null); }}
          onChanged={reload}
        />
      )}

      {upgradeOpen && !order && (
        <div className="modal-mask" onClick={() => setUpgradeOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>升级套餐档位</h3>
            <p className="small muted">补差金额按当前账期剩余自然日折算，以服务端最终报价为准；当前套餐剩余积分可照常使用至到期。</p>

            {options.length === 0 ? (
              <div className="state-box" style={{ marginTop: 14 }}>
                当前没有比现有档位更高、且配置了同账期价格的档位可升级。
                <div style={{ marginTop: 12 }}><a className="btn primary" href="/pricing">前往定价页选购</a></div>
              </div>
            ) : (
              <>
                <div className="field" style={{ marginTop: 16 }}>
                  <label>目标档位</label>
                  <div className="stack">
                    {options.map(({ plan, tier, price, diff }) => (
                      <label
                        key={tier.id}
                        className="row-between"
                        style={{ padding: '10px 12px', border: `1px solid ${targetTierId === tier.id ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 8, cursor: 'pointer' }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <input type="radio" name="upgrade-tier" checked={targetTierId === tier.id} onChange={() => setTargetTierId(tier.id)} />
                          <span>{plan.name} · {Number(tier.monthlyCredits).toLocaleString('zh-CN')} 积分 / 月</span>
                        </span>
                        <span className="small muted">
                          {diff === null ? `标准价 ¥${yuan(price)}` : `预估补差 ¥${yuan(Math.max(0, diff))}`}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label>支付方式</label>
                  <ProviderPicker value={provider} onChange={setProvider} />
                  <div className="xsmall muted" style={{ marginTop: 6 }}>当前支付方式：{PROVIDER_LABEL[provider] ?? provider}。</div>
                </div>
              </>
            )}

            {upgradeError && <div className="error-box" style={{ marginTop: 12 }}>{upgradeError}</div>}
            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn" type="button" onClick={() => setUpgradeOpen(false)}>取消</button>
              {options.length > 0 && (
                <button className="btn primary" type="button" disabled={!targetTierId || submitting} onClick={submitUpgrade}>
                  {submitting ? '提交中…' : '确认升级并下单'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function SubscriptionPage() {
  return <DashboardShell><SubscriptionContent /></DashboardShell>;
}
