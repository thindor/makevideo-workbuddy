'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import {
  PayOrderModal,
  ProviderPicker,
  PROVIDER_LABEL,
  yuan,
  type Order,
  type PayProvider,
} from './PaymentFlow';

interface CreditPack {
  id: string;
  code?: string;
  credits: number;
  priceCny: number;
}

/** 购买积分包：拉可用套餐 → 选包与支付方式 → 下单 → 走统一支付弹窗。需有有效订阅。 */
export function BuyCredits({
  onDone,
  label = '购买积分包',
  className = 'btn primary',
}: {
  onDone?: () => void;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [packs, setPacks] = useState<CreditPack[]>([]);
  const [packId, setPackId] = useState('');
  const [provider, setProvider] = useState<PayProvider>('ALIPAY');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<Order | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    apiRequest<CreditPack[]>('/catalog/credit-packs')
      .then((data) => {
        if (!alive) return;
        const list = Array.isArray(data) ? data : [];
        setPacks(list);
        setPackId(list[0]?.id ?? '');
        setLoading(false);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setError(e.message);
        setLoading(false);
      });
    return () => { alive = false; };
  }, [open]);

  function close() {
    setOpen(false);
    setOrder(null);
    setError('');
  }

  async function createOrder() {
    if (!packId || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await apiRequest<Order>('/credit-pack-orders', {
        method: 'POST',
        body: JSON.stringify({ creditPackId: packId, provider }),
      });
      setOrder(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  const needPlan = error.includes('套餐') || error.includes('订阅');

  return (
    <>
      <button className={className} type="button" onClick={() => setOpen(true)}>{label}</button>

      {open && order && (
        <PayOrderModal
          order={order}
          onClose={close}
          onChanged={() => { onDone?.(); }}
        />
      )}

      {open && !order && (
        <div className="modal-mask" onClick={close}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>购买积分包</h3>
            <p className="small muted">积分包用于套餐用户当月临时补充，需在有效期内使用，不可提现。价格由服务端确定。</p>

            {loading && <div className="state-box loading" style={{ marginTop: 14 }}><i className="spin" /> 正在加载积分包…</div>}

            {!loading && packs.length === 0 && !error && (
              <div className="state-box" style={{ marginTop: 14 }}>
                当前暂无可购买的积分包。如需积分请先开通套餐，或稍后再来。
                <div style={{ marginTop: 12 }}><a className="btn primary" href="/pricing">前往定价页</a></div>
              </div>
            )}

            {!loading && packs.length > 0 && (
              <>
                <div className="field" style={{ marginTop: 16 }}>
                  <label>选择积分包</label>
                  <div className="stack">
                    {packs.map((pack) => (
                      <label
                        key={pack.id}
                        className="row-between"
                        style={{ padding: '10px 12px', border: `1px solid ${packId === pack.id ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 8, cursor: 'pointer' }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <input type="radio" name="credit-pack" checked={packId === pack.id} onChange={() => setPackId(pack.id)} />
                          <span>{Number(pack.credits).toLocaleString('zh-CN')} 积分</span>
                          {pack.code && <span className="xsmall muted">{pack.code}</span>}
                        </span>
                        <strong>¥{yuan(Number(pack.priceCny))}</strong>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label>支付方式</label>
                  <ProviderPicker value={provider} onChange={setProvider} />
                  <div className="xsmall muted" style={{ marginTop: 6 }}>当前支付方式：{PROVIDER_LABEL[provider] ?? provider}。下单后不可更换。</div>
                </div>
              </>
            )}

            {error && (
              <div className="error-box" style={{ marginTop: 14 }}>
                {needPlan ? (
                  <>购买失败：{error}。<a className="link" href="/pricing"> 前往开通套餐</a>后再加购积分包。</>
                ) : (
                  <>购买失败：{error}</>
                )}
              </div>
            )}

            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn" type="button" onClick={close}>取消</button>
              {!loading && packs.length > 0 && (
                <button className="btn primary" type="button" disabled={!packId || submitting} onClick={createOrder}>
                  {submitting ? '下单中…' : `提交订单 · ¥${yuan(Number(packs.find((p) => p.id === packId)?.priceCny ?? 0))}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
