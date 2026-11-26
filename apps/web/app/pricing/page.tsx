'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

type Period = 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
type Provider = 'ALIPAY' | 'WECHAT' | 'OFFLINE_TRANSFER';

interface Tier {
  id: string;
  monthlyCredits: number;
  isDefault: boolean;
  sortOrder: number;
  prices: Partial<Record<Period, number>>;
}

interface Plan {
  id: string;
  code: string;
  name: string;
  status: string;
  tiers: Tier[];
}

interface Quote {
  quoteToken: string;
  planId: string;
  planName: string;
  tierId: string;
  monthlyCredits: number;
  period: Period;
  amountCny: number;
  months: number;
  quoteExpiresAt: string;
}

interface CreditPack {
  id: string;
  code: string;
  credits: number;
  priceCny: number;
}

interface Order {
  id: string;
  orderNo: string;
  kind: string;
  amountCny: number;
  currency: string;
  provider: Provider;
  status: string;
  expiresAt: string;
  isSandbox?: boolean;
  transferNote?: string | null;
  reviewNote?: string | null;
}

const PERIODS: { key: Period; label: string; sub: string; unit: string }[] = [
  { key: 'MONTHLY', label: '月付', sub: '灵活按月', unit: '月' },
  { key: 'QUARTERLY', label: '季付', sub: '更划算', unit: '季' },
  { key: 'YEARLY', label: '年付', sub: '最优惠', unit: '年' },
];

const PROVIDERS: { key: Provider; label: string; desc: string; icon: string }[] = [
  { key: 'ALIPAY', label: '支付宝', desc: '在线支付，演示环境使用沙箱验收', icon: '支' },
  { key: 'WECHAT', label: '微信支付', desc: '在线支付，演示环境使用沙箱验收', icon: '微' },
  { key: 'OFFLINE_TRANSFER', label: '线下转账', desc: '下单后按说明转账并申报流水', icon: '转' },
];

const STATUS_LABEL: Record<string, string> = {
  PENDING_PAYMENT: '待支付',
  PENDING_MANUAL_REVIEW: '待人工核账',
  PAID: '已支付',
  EXPIRED: '已过期',
  CANCELLED: '已取消',
  REFUNDED: '已退款',
  RECONCILE_ERROR: '对账异常',
};

const PLAN_PERKS: Record<string, string[]> = {
  BASIC: ['每月 6,000 积分', '原文朗读 / AI 改编口播', '竖屏 9:16 与横屏 16:9', '逐镜确认与原文依据标注'],
  PRO: ['包含基础版全部功能', '更高每月积分额度', '音色试听与自定义素材', '优先任务队列'],
  MAX: ['包含进阶版全部功能', '最高每月积分额度', '团队高频生产', '专属支持与问题优先响应'],
};

const DEFAULT_PERKS = [
  '每月积分按档位发放',
  '原文朗读 / AI 改编口播',
  '逐镜确认与原文依据标注',
  '可加购积分包应急',
];

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function yuan(cents: unknown): string | null {
  const n = num(cents, Number.NaN);
  if (!Number.isFinite(n)) return null;
  const value = n / 100;
  return Number.isInteger(value) ? value.toLocaleString('zh-CN') : value.toFixed(2);
}

function normalizePlans(raw: unknown): Plan[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : (root.items ?? root.plans ?? root.data ?? []);
  if (!Array.isArray(list)) return [];

  return (list as unknown[])
    .map((entry) => {
      const plan = (entry ?? {}) as Record<string, unknown>;
      const tiersRaw = Array.isArray(plan.tiers) ? plan.tiers : [];
      const tiers: Tier[] = (tiersRaw as unknown[])
        .map((item, index) => {
          const tier = (item ?? {}) as Record<string, unknown>;
          const prices: Partial<Record<Period, number>> = {};
          const rawPrices = tier.prices;

          if (Array.isArray(rawPrices)) {
            (rawPrices as unknown[]).forEach((priceItem) => {
              const price = (priceItem ?? {}) as Record<string, unknown>;
              const key = String(price.period ?? '').toUpperCase();
              if (key === 'MONTHLY' || key === 'QUARTERLY' || key === 'YEARLY') {
                prices[key] = num(price.amountCny ?? price.priceCny ?? price.amount);
              }
            });
          } else if (rawPrices && typeof rawPrices === 'object') {
            Object.entries(rawPrices as Record<string, unknown>).forEach(([rawKey, value]) => {
              const key = rawKey.toUpperCase();
              if (key === 'MONTHLY' || key === 'QUARTERLY' || key === 'YEARLY') {
                prices[key as Period] = num(value);
              }
            });
          }

          return {
            id: String(tier.id ?? ''),
            monthlyCredits: num(tier.monthlyCredits ?? tier.credits),
            isDefault: Boolean(tier.isDefault),
            sortOrder: num(tier.sortOrder, index),
            prices,
          };
        })
        .filter((tier) => tier.id && tier.monthlyCredits > 0)
        .sort((a, b) => a.sortOrder - b.sortOrder);

      return {
        id: String(plan.id ?? ''),
        code: String(plan.code ?? ''),
        name: String(plan.name ?? plan.code ?? '未命名套餐'),
        status: String(plan.status ?? ''),
        tiers,
      };
    })
    .filter((plan) => plan.id && plan.tiers.length > 0);
}

function perksFor(plan: Plan): string[] {
  return PLAN_PERKS[plan.code] ?? PLAN_PERKS[plan.name] ?? DEFAULT_PERKS;
}

function statusBadge(status: string) {
  if (status === 'PAID') return 'badge ok';
  if (status === 'PENDING_MANUAL_REVIEW') return 'badge wait';
  if (['EXPIRED', 'CANCELLED', 'REFUNDED', 'RECONCILE_ERROR'].includes(status)) return 'badge gray';
  return 'badge';
}

export default function PricingPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [packs, setPacks] = useState<CreditPack[]>([]);
  const [period, setPeriod] = useState<Period>('MONTHLY');
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [selectedTiers, setSelectedTiers] = useState<Record<string, string>>({});

  const [checkout, setCheckout] = useState<{ plan: Plan; tier: Tier } | null>(null);
  const [provider, setProvider] = useState<Provider>('ALIPAY');
  const [order, setOrder] = useState<Order | null>(null);
  const [transferNote, setTransferNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [done, setDone] = useState<'' | 'sandbox' | 'transfer'>('');

  const [packCheckout, setPackCheckout] = useState<CreditPack | null>(null);
  const [packOrder, setPackOrder] = useState<Order | null>(null);
  const [packProvider, setPackProvider] = useState<Provider>('ALIPAY');
  const [packBusy, setPackBusy] = useState(false);
  const [packError, setPackError] = useState('');
  const [packDone, setPackDone] = useState('');

  useEffect(() => {
    apiRequest<unknown>('/catalog/plans')
      .then((raw) => {
        setPlans(normalizePlans(raw));
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
    apiRequest<CreditPack[]>('/catalog/credit-packs')
      .then((rows) => setPacks(Array.isArray(rows) ? rows : []))
      .catch(() => setPacks([]));
  }, []);

  function tierOf(plan: Plan): Tier | undefined {
    return (
      plan.tiers.find((tier) => tier.id === selectedTiers[plan.id]) ??
      plan.tiers.find((tier) => tier.isDefault) ??
      plan.tiers[0]
    );
  }

  async function startCheckout(plan: Plan, tier: Tier) {
    setActionError('');
    try {
      await apiRequest('/auth/me');
    } catch {
      window.location.href = '/login?next=/pricing';
      return;
    }
    setCheckout({ plan, tier });
    setProvider('ALIPAY');
    setOrder(null);
    setTransferNote('');
    setDone('');
  }

  function closeCheckout() {
    if (busy) return;
    setCheckout(null);
    setOrder(null);
    setActionError('');
    setDone('');
  }

  async function createOrder() {
    if (!checkout || busy) return;
    setBusy(true);
    setActionError('');
    try {
      const quote = await apiRequest<Quote>('/subscriptions/quote', {
        method: 'POST',
        body: JSON.stringify({ tierId: checkout.tier.id, period }),
      });
      if (!quote?.quoteToken) throw new Error('报价返回无效，请重试');
      const created = await apiRequest<Order>('/subscriptions', {
        method: 'POST',
        body: JSON.stringify({ quoteToken: quote.quoteToken, provider }),
      });
      setOrder(created);
    } catch (e) {
      setActionError((e as Error).message || '创建订单失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  async function sandboxPay() {
    if (!order || busy) return;
    setBusy(true);
    setActionError('');
    try {
      await apiRequest(`/orders/${encodeURIComponent(order.id)}/sandbox-pay`, { method: 'POST' });
      setDone('sandbox');
    } catch (e) {
      setActionError((e as Error).message || '沙箱支付失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  async function declareTransfer() {
    if (!order || busy) return;
    const note = transferNote.trim();
    if (!note) {
      setActionError('请填写转账说明，例如转账时间、金额与流水号后四位');
      return;
    }
    setBusy(true);
    setActionError('');
    try {
      await apiRequest(`/orders/${encodeURIComponent(order.id)}/transfer-declared`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      setDone('transfer');
    } catch (e) {
      setActionError((e as Error).message || '提交转账声明失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  async function startPackCheckout(pack: CreditPack) {
    setPackError('');
    try {
      await apiRequest('/auth/me');
    } catch {
      window.location.href = '/login?next=/pricing';
      return;
    }
    setPackCheckout(pack);
    setPackOrder(null);
    setPackProvider('ALIPAY');
    setPackDone('');
  }

  function closePackCheckout() {
    if (packBusy) return;
    setPackCheckout(null);
    setPackOrder(null);
    setPackError('');
    setPackDone('');
  }

  async function createPackOrder() {
    if (!packCheckout || packBusy) return;
    setPackBusy(true);
    setPackError('');
    try {
      const created = await apiRequest<Order>('/credit-pack-orders', {
        method: 'POST',
        body: JSON.stringify({ creditPackId: packCheckout.id, provider: packProvider }),
      });
      setPackOrder(created);
    } catch (e) {
      setPackError((e as Error).message || '创建加购订单失败，请确认已有有效套餐');
    } finally {
      setPackBusy(false);
    }
  }

  async function payPackOrder() {
    if (!packOrder || packBusy) return;
    setPackBusy(true);
    setPackError('');
    try {
      await apiRequest(`/orders/${encodeURIComponent(packOrder.id)}/sandbox-pay`, { method: 'POST' });
      setPackDone('sandbox');
    } catch (e) {
      setPackError((e as Error).message || '沙箱支付失败，请稍后重试');
    } finally {
      setPackBusy(false);
    }
  }

  return (
    <main className="page">
      <div className="wrap">
        <section className="hero" style={{ padding: '56px 0 20px' }}>
          <span className="tag">定价</span>
          <h1>选择适合你的<span className="grad">创作节奏</span></h1>
          <p>按套餐获得每月积分，用积分驱动口播稿、配音、分镜与整片合成。支持月付、季付、年付与多种积分档位。</p>
        </section>

        <div className="pricing-toolbar" style={{ marginBottom: 14, justifyContent: 'flex-start' }}>
          <div className="tabs-inline period-tabs">
            {PERIODS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={period === item.key ? 'active' : ''}
                onClick={() => setPeriod(item.key)}
              >
                <strong>{item.label}</strong>
                <span className="xsmall muted">{item.sub}</span>
              </button>
            ))}
          </div>
        </div>

        {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载套餐…</div>}
        {state === 'error' && (
          <div className="error-box">
            套餐加载失败：{error}。请稍后刷新重试。
          </div>
        )}
        {state === 'ok' && plans.length === 0 && <div className="state-box">暂无已发布的套餐，请稍后再来。</div>}

        {state === 'ok' && plans.length > 0 && (
          <section className="grid cols-3">
            {plans.map((plan, index) => {
              const tier = tierOf(plan);
              const price = tier ? yuan(tier.prices[period]) : null;
              const monthly = tier ? yuan(tier.prices.MONTHLY) : null;
              const numericPrice = price === null ? Number.NaN : Number(price.replace(/,/g, ''));
              const perMonth = period !== 'MONTHLY' && Number.isFinite(numericPrice) && numericPrice > 0
                ? (numericPrice / (period === 'QUARTERLY' ? 3 : 12)).toFixed(0)
                : null;
              const canBuy = Boolean(tier && price !== null);

              return (
                <div
                  className={`card plan ${index === 1 ? 'featured' : ''}`}
                  key={plan.id}
                  style={{ display: 'flex', flexDirection: 'column' }}
                >
                  <div className="row-between">
                    <h3 style={{ margin: 0 }}>{plan.name}</h3>
                    {index === 1 && <span className="badge">推荐</span>}
                  </div>
                  <div className="plan-price">
                    {price === null ? '—' : `¥${price}`}
                    <small> / {PERIODS.find((item) => item.key === period)?.unit ?? '月'}</small>
                  </div>
                  <p className="small muted">
                    {perMonth
                      ? `折合每月约 ¥${perMonth}（月付 ¥${monthly ?? '—'}）`
                      : '按月付费，随时可升级'}
                  </p>

                  {plan.tiers.length > 1 && (
                    <div style={{ marginTop: 12 }}>
                      <span className="xsmall muted">积分档位</span>
                      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                        {plan.tiers.map((item) => {
                          const active = item.id === tier?.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              className="mini-btn"
                              onClick={() => setSelectedTiers((prev) => ({ ...prev, [plan.id]: item.id }))}
                              style={active ? { background: 'var(--primary-soft)', borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
                            >
                              {item.monthlyCredits.toLocaleString('zh-CN')} 积分/月
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="divider" style={{ margin: '16px 0' }} />
                  <div className="metric" style={{ fontSize: 22, margin: '0 0 12px' }}>
                    {tier ? tier.monthlyCredits.toLocaleString('zh-CN') : '—'}
                    <span className="small muted" style={{ fontWeight: 400 }}> 积分 / 月</span>
                  </div>
                  <ul style={{ margin: '0 0 8px', paddingLeft: 18, color: 'var(--muted)', lineHeight: 2, flex: 1 }}>
                    {perksFor(plan).map((perk) => <li key={perk}>{perk}</li>)}
                  </ul>
                  <button
                    className="btn primary"
                    type="button"
                    disabled={!canBuy}
                    onClick={() => tier && startCheckout(plan, tier)}
                  >
                    {canBuy ? '立即购买' : '该账期暂未开放'}
                  </button>
                  <a className="link small" href="#credit-packs" style={{ marginTop: 10 }}>额外加购积分 →</a>
                </div>
              );
            })}
          </section>
        )}

        {packs.length > 0 && (
          <section className="section" id="credit-packs">
            <h2>额外加购积分</h2>
            <p className="small muted" style={{ marginTop: 6 }}>已开通套餐的用户可加购，积分有效期与当前套餐的到期日一致。</p>
            <div className="grid cols-3" style={{ marginTop: 16 }}>
              {packs.map((pack) => (
                <div className="card" key={pack.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="metric" style={{ fontSize: 24 }}>
                    {pack.credits.toLocaleString('zh-CN')}
                    <span className="small muted" style={{ fontWeight: 400 }}> 积分</span>
                  </div>
                  <div className="plan-price" style={{ fontSize: 28 }}>¥{yuan(pack.priceCny) ?? '—'}</div>
                  <p className="small muted" style={{ flex: 1, margin: 0 }}>与当前套餐同一到期日，到期自动清零。</p>
                  <button className="btn primary" type="button" onClick={() => void startPackCheckout(pack)}>选择加购</button>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="section">
          <h2>购买与积分规则</h2>
          <div className="grid cols-2" style={{ marginTop: 16 }}>
            <div className="card">
              <h3>积分逐月发放</h3>
              <p>订阅生效后按账期逐月发放积分，季付与年付会在每个自然月发放当月额度。</p>
            </div>
            <div className="card">
              <h3>月末清零</h3>
              <p>当月未使用的积分在月末自动清零，不累计到下月，请在账期内合理安排用量。</p>
            </div>
            <div className="card">
              <h3>积分包需有效套餐</h3>
              <p>积分包仅用于临时补充，必须在存在有效订阅套餐时才能加购，发放后与当前套餐同一到期日。</p>
            </div>
            <div className="card">
              <h3>可退款原则</h3>
              <p>虚拟服务开通后原则上不支持无理由退款；特殊情况按未消耗额度与实际用量审核处理，详见服务条款。</p>
            </div>
          </div>
        </section>

        <section className="section">
          <h2>常见问题</h2>
          <div className="faq" style={{ marginTop: 16 }}>
            <details><summary>积分是怎么扣的？</summary><p>生成口播稿、配音、分镜与合成时按任务单价预占积分，任务成功后按实际用量结算，失败会退回预占。流水可在「积分与账单」查看。</p></details>
            <details><summary>积分包可以单独买吗？</summary><p>不可以。积分包是套餐用户的临时补充额度，需要先有有效订阅套餐才能加购，且积分与当前套餐同一到期日。</p></details>
            <details><summary>可以退款吗？</summary><p>虚拟服务一经开通原则上不支持无理由退款。特殊情况请参照<a className="link" href="/terms">服务条款</a>或联系客服，我们会按未消耗额度与实际情况处理。</p></details>
            <details><summary>更多问题？</summary><p>可以前往<a className="link" href="/faq">帮助中心</a>查看导入、素材与导出相关的常见问题。</p></details>
          </div>
        </section>
      </div>

      {checkout && (
        <div className="modal-mask" onClick={() => closeCheckout()}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="确认订单"
            onClick={(event) => event.stopPropagation()}
            style={{ maxWidth: 540 }}
          >
            <div className="row-between">
              <h3 style={{ margin: 0 }}>{done ? '支付结果' : order ? '完成支付' : '确认订单'}</h3>
              <button className="mini-btn" type="button" onClick={closeCheckout} disabled={busy}>关闭</button>
            </div>

            <div className="panel" style={{ padding: 16, margin: '16px 0', boxShadow: 'none' }}>
              <div className="row-between">
                <span className="small muted">套餐 / 档位</span>
                <span>{checkout.plan.name} · {checkout.tier.monthlyCredits.toLocaleString('zh-CN')} 积分/月</span>
              </div>
              <div className="row-between" style={{ marginTop: 8 }}>
                <span className="small muted">账期</span>
                <span>{PERIODS.find((item) => item.key === period)?.label} / {PERIODS.find((item) => item.key === period)?.unit}</span>
              </div>
              <div className="row-between" style={{ marginTop: 8 }}>
                <span className="small muted">应付金额</span>
                <strong style={{ fontSize: 20 }}>¥{order ? (yuan(order.amountCny) ?? '—') : (yuan(checkout.tier.prices[period]) ?? '—')}</strong>
              </div>
              {order && (
                <>
                  <div className="divider" style={{ margin: '12px 0' }} />
                  <div className="row-between">
                    <span className="small muted">订单号</span>
                    <span className="xsmall">{order.orderNo}</span>
                  </div>
                  <div className="row-between" style={{ marginTop: 8 }}>
                    <span className="small muted">订单状态</span>
                    <span className={statusBadge(order.status)}>{STATUS_LABEL[order.status] ?? order.status}</span>
                  </div>
                </>
              )}
            </div>

            {actionError && <div className="error-box">{actionError}</div>}

            {done === 'sandbox' && (
              <div className="notice" style={{ marginBottom: 0 }}>
                <strong>演示环境支付成功</strong>（沙箱订单，未发生真实扣款）。订阅与积分已入账，可到订单列表查看。
                <div style={{ marginTop: 14 }}>
                  <a className="btn primary" href="/dashboard/orders">查看订单与积分</a>
                </div>
              </div>
            )}

            {done === 'transfer' && (
              <div className="notice" style={{ marginBottom: 0 }}>
                <strong>转账声明已提交</strong>，订单进入待人工核账状态。核账通过后订阅将自动生效，请留意订单状态。
                <div style={{ marginTop: 14 }}>
                  <a className="btn primary" href="/dashboard/orders">查看订单状态</a>
                </div>
              </div>
            )}

            {!done && !order && (
              <>
                <div className="small muted" style={{ marginBottom: 10 }}>选择支付方式</div>
                <div className="stack" style={{ gap: 10, marginBottom: 18 }}>
                  {PROVIDERS.map((item) => {
                    const active = provider === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setProvider(item.key)}
                        className="row"
                        style={{
                          alignItems: 'center',
                          gap: 12,
                          textAlign: 'left',
                          width: '100%',
                          border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
                          background: active ? 'var(--primary-soft)' : 'var(--surface)',
                          borderRadius: 12,
                          padding: '12px 14px',
                        }}
                      >
                        <span
                          style={{
                            width: 34,
                            height: 34,
                            flex: '0 0 34px',
                            borderRadius: 9,
                            background: active ? 'var(--primary)' : 'var(--surface-soft)',
                            color: active ? '#fff' : 'var(--muted)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 600,
                          }}
                        >
                          {item.icon}
                        </span>
                        <span style={{ flex: 1 }}>
                          <strong>{item.label}</strong>
                          <span className="xsmall muted" style={{ display: 'block' }}>{item.desc}</span>
                        </span>
                        <span
                          style={{
                            width: 18,
                            height: 18,
                            flex: '0 0 18px',
                            borderRadius: '50%',
                            border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
                            background: active ? 'var(--primary)' : 'transparent',
                            color: '#fff',
                            fontSize: 12,
                            lineHeight: '16px',
                            textAlign: 'center',
                          }}
                        >
                          {active ? '✓' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button className="btn primary grad-bg" type="button" style={{ width: '100%' }} disabled={busy} onClick={createOrder}>
                  {busy ? '正在创建订单…' : '提交订单'}
                </button>
              </>
            )}

            {!done && order && (
              <div className="stack" style={{ gap: 14 }}>
                {order.isSandbox && (
                  <div className="demo-tip" style={{ margin: 0 }}>
                    <strong>演示环境</strong>：当前未接入真实商户收款，沙箱支付仅用于功能验收，不会产生真实扣款。
                    <div style={{ marginTop: 10 }}>
                      <button className="btn primary" type="button" disabled={busy} onClick={sandboxPay}>
                        {busy ? '处理中…' : '演示环境 · 沙箱支付'}
                      </button>
                    </div>
                  </div>
                )}

                {provider === 'OFFLINE_TRANSFER' ? (
                  <div className="panel" style={{ padding: 16, boxShadow: 'none' }}>
                    <h3 style={{ margin: '0 0 8px' }}>线下转账说明</h3>
                    <p className="small muted" style={{ margin: 0 }}>
                      请按订单金额 ¥{yuan(order.amountCny) ?? '—'} 完成转账，并在下方填写转账时间、金额与流水号后四位。
                      提交后订单进入待人工核账，核账通过后订阅自动生效。请勿重复提交。
                    </p>
                    <div className="field" style={{ marginTop: 14, marginBottom: 0 }}>
                      <label htmlFor="transfer-note">转账说明</label>
                      <textarea
                        id="transfer-note"
                        className="textarea"
                        style={{ minHeight: 88 }}
                        value={transferNote}
                        onChange={(event) => setTransferNote(event.target.value)}
                        placeholder="例如：2026-11-22 14:30 通过银行转账 ¥59.00，流水号后四位 1234"
                      />
                    </div>
                    <button className="btn primary" type="button" style={{ width: '100%', marginTop: 12 }} disabled={busy} onClick={declareTransfer}>
                      {busy ? '提交中…' : '我已转账，提交声明'}
                    </button>
                  </div>
                ) : (
                  !order.isSandbox && (
                    <div className="notice" style={{ margin: 0 }}>
                      支付渠道接入中，当前订单可在订单列表查看；如需体验完整流程，请在演示环境使用沙箱支付。
                    </div>
                  )
                )}

                <a className="btn" href="/dashboard/orders" style={{ width: '100%' }}>前往订单列表</a>
              </div>
            )}
          </div>
        </div>
      )}

      {packCheckout && (
        <div className="modal-mask" onClick={() => closePackCheckout()}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="加购积分包"
            onClick={(event) => event.stopPropagation()}
            style={{ maxWidth: 500 }}
          >
            <div className="row-between">
              <h3 style={{ margin: 0 }}>{packDone ? '加购完成' : packOrder ? '完成支付' : '确认加购'}</h3>
              <button className="mini-btn" type="button" onClick={closePackCheckout} disabled={packBusy}>关闭</button>
            </div>

            <div className="panel" style={{ padding: 16, margin: '16px 0', boxShadow: 'none' }}>
              <div className="row-between">
                <span className="small muted">加购积分</span>
                <span>{packCheckout.credits.toLocaleString('zh-CN')} 积分</span>
              </div>
              <div className="row-between" style={{ marginTop: 8 }}>
                <span className="small muted">应付金额</span>
                <strong style={{ fontSize: 20 }}>¥{packOrder ? (yuan(packOrder.amountCny) ?? '—') : (yuan(packCheckout.priceCny) ?? '—')}</strong>
              </div>
              <div className="row-between" style={{ marginTop: 8 }}>
                <span className="small muted">有效期</span>
                <span>与当前套餐同一到期日</span>
              </div>
              {packOrder && (
                <>
                  <div className="divider" style={{ margin: '12px 0' }} />
                  <div className="row-between">
                    <span className="small muted">订单号</span>
                    <span className="xsmall">{packOrder.orderNo}</span>
                  </div>
                  <div className="row-between" style={{ marginTop: 8 }}>
                    <span className="small muted">订单状态</span>
                    <span className={statusBadge(packOrder.status)}>{STATUS_LABEL[packOrder.status] ?? packOrder.status}</span>
                  </div>
                </>
              )}
            </div>

            {packError && <div className="error-box">{packError}</div>}

            {packDone ? (
              <div className="notice" style={{ marginBottom: 0 }}>
                <strong>演示环境加购成功</strong>（沙箱订单，未发生真实扣款）。积分已按套餐到期日入账。
                <div style={{ marginTop: 14 }}>
                  <a className="btn primary" href="/dashboard/orders">查看订单与积分</a>
                </div>
              </div>
            ) : !packOrder ? (
              <>
                <div className="field" style={{ marginBottom: 14 }}>
                  <label htmlFor="pack-provider">支付方式</label>
                  <select
                    id="pack-provider"
                    className="select"
                    value={packProvider}
                    onChange={(e) => setPackProvider(e.target.value as Provider)}
                  >
                    {PROVIDERS.map((item) => (
                      <option key={item.key} value={item.key}>{item.label} · {item.desc}</option>
                    ))}
                  </select>
                </div>
                <button className="btn primary grad-bg" type="button" style={{ width: '100%' }} disabled={packBusy} onClick={createPackOrder}>
                  {packBusy ? '正在创建订单…' : '提交加购订单'}
                </button>
              </>
            ) : (
              <div className="stack" style={{ gap: 14 }}>
                {packOrder.isSandbox ? (
                  <button className="btn primary" type="button" style={{ width: '100%' }} disabled={packBusy} onClick={payPackOrder}>
                    {packBusy ? '处理中…' : '演示环境 · 沙箱支付'}
                  </button>
                ) : (
                  <div className="notice" style={{ margin: 0 }}>
                    支付渠道接入中，当前订单可在订单列表查看；如需体验完整流程，请在演示环境使用沙箱支付。
                  </div>
                )}
                <a className="btn" href="/dashboard/orders" style={{ width: '100%' }}>前往订单列表</a>
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
