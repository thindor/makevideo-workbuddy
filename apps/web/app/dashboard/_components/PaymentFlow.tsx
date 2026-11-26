'use client';

import { useState } from 'react';
import { apiRequest } from '../../../lib/api';

/** 后端 presentOrder 返回结构（容错：可选字段按缺省处理）。 */
export interface Order {
  id: string;
  orderNo: string;
  kind: string;
  amountCny: number;
  currency?: string;
  provider: string;
  status: string;
  snapshot?: Record<string, unknown> | string;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  transferNote?: string | null;
  reviewNote?: string | null;
  isSandbox?: boolean;
}

export type PayProvider = 'ALIPAY' | 'WECHAT_PAY' | 'OFFLINE_TRANSFER';

export const PAY_PROVIDERS: { value: PayProvider; label: string; hint: string }[] = [
  { value: 'ALIPAY', label: '支付宝', hint: '沙箱环境将模拟支付宝支付' },
  { value: 'WECHAT_PAY', label: '微信支付', hint: '沙箱环境将模拟微信支付' },
  { value: 'OFFLINE_TRANSFER', label: '线下转账', hint: '提交后进入待人工核账' },
];

export const PROVIDER_LABEL: Record<string, string> = {
  ALIPAY: '支付宝',
  WECHAT_PAY: '微信支付',
  OFFLINE_TRANSFER: '线下转账',
};

export const ORDER_KIND_LABEL: Record<string, string> = {
  SUBSCRIPTION: '套餐开通',
  RENEWAL: '套餐续费',
  CREDIT_PACK: '积分包',
  UPGRADE: '套餐升级',
};

export const ORDER_STATUS: Record<string, { label: string; tone: string }> = {
  PENDING_PAYMENT: { label: '待支付', tone: 'wait' },
  PENDING_MANUAL_REVIEW: { label: '待人工核账', tone: 'wait' },
  PAID: { label: '已支付', tone: 'ok' },
  EXPIRED: { label: '已过期', tone: 'gray' },
  CANCELLED: { label: '已取消', tone: 'gray' },
  REFUNDED: { label: '已退款', tone: 'danger' },
  RECONCILE_ERROR: { label: '核账异常', tone: 'danger' },
};

export function yuan(cents: number) {
  const value = Number(cents) / 100;
  return Number.isInteger(value) ? value.toLocaleString('zh-CN') : value.toFixed(2);
}

export function fmtDate(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}

/** 容错读取订单快照字段（snapshot 可能是对象或 JSON 字符串）。 */
export function snapshotValue(order: Order, key: string): string {
  let snap = order.snapshot;
  if (typeof snap === 'string') {
    try { snap = JSON.parse(snap) as Record<string, unknown>; } catch { return '—'; }
  }
  if (!snap || typeof snap !== 'object') return '—';
  const value = (snap as Record<string, unknown>)[key];
  return value === undefined || value === null ? '—' : String(value);
}

/** 支付方式选择器：下单时选择；已创建订单用 disabledValues 锁定不可切换。 */
export function ProviderPicker({
  value,
  onChange,
  disabledValues = [],
}: {
  value: string;
  onChange: (value: PayProvider) => void;
  disabledValues?: string[];
}) {
  return (
    <div className="toolbar" style={{ flexWrap: 'wrap' }}>
      {PAY_PROVIDERS.map((p) => {
        const disabled = disabledValues.includes(p.value);
        return (
          <button
            key={p.value}
            type="button"
            className={`btn ${value === p.value ? 'primary' : ''}`}
            disabled={disabled}
            title={disabled ? '该订单支付方式在下单时已确定，无法修改' : p.hint}
            onClick={() => onChange(p.value)}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 订单支付弹窗：根据订单已确定的支付方式执行支付。
 * - 在线渠道（支付宝/微信）：沙箱环境调用 sandbox-pay 模拟支付成功。
 * - 线下转账：提交转账声明，订单进入待人工核账。
 */
export function PayOrderModal({
  order,
  onClose,
  onChanged,
}: {
  order: Order;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const [note, setNote] = useState('');
  const [receiptKey, setReceiptKey] = useState('');
  const [selected, setSelected] = useState(order.provider);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<'paid' | 'declared' | null>(null);

  const isOffline = order.provider === 'OFFLINE_TRANSFER';
  const mismatch = selected !== order.provider;

  async function pay() {
    if (mismatch || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      if (isOffline) {
        const body: { note: string; receiptKey?: string } = { note: note.trim() };
        if (receiptKey.trim()) body.receiptKey = receiptKey.trim();
        await apiRequest(`/orders/${order.id}/transfer-declared`, { method: 'POST', body: JSON.stringify(body) });
        setDone('declared');
      } else {
        await apiRequest(`/orders/${order.id}/sandbox-pay`, { method: 'POST' });
        setDone('paid');
      }
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>订单支付 · {order.orderNo}</h3>
        <p className="small muted">
          {ORDER_KIND_LABEL[order.kind] ?? order.kind} · 金额 ¥{yuan(order.amountCny)}
          {order.isSandbox && <span className="badge" style={{ marginLeft: 8 }}>沙箱订单</span>}
        </p>

        <div className="field" style={{ marginTop: 16 }}>
          <label>支付方式</label>
          <ProviderPicker
            value={selected}
            onChange={(v) => { setSelected(v); setError(''); }}
          />
          {mismatch && (
            <p className="xsmall muted" style={{ margin: '6px 0 0' }}>
              本单支付方式为「{PROVIDER_LABEL[order.provider] ?? order.provider}」，下单后不可更换；如需改用其他方式，请在下单时选择。
            </p>
          )}
          <p className="xsmall muted" style={{ margin: '6px 0 0' }}>
            {isOffline ? '线下转账需提交声明，支付状态由运营人工核账后更新。' : '当前为沙箱环境，点击「沙箱支付」将模拟支付成功并即时到账，不涉及真实收款。'}
          </p>
        </div>

        {done ? (
          <div className="notice" style={{ marginTop: 14 }}>
            {done === 'paid'
              ? '沙箱支付成功，订单已完成，积分/套餐已到账。'
              : '转账声明已提交，订单进入「待人工核账」，请等待运营确认。'}
          </div>
        ) : (
          <>
            {isOffline && (
              <>
                <div className="field" style={{ marginTop: 14 }}>
                  <label>转账说明</label>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 90 }}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="例如：已于今日通过银行转账，转账人、时间与尾号"
                  />
                </div>
                <div className="field">
                  <label>凭证标识（可选）</label>
                  <input className="input" value={receiptKey} onChange={(e) => setReceiptKey(e.target.value)} placeholder="已上传凭证的对象键或编号" />
                </div>
              </>
            )}
            {error && <div className="error-box" style={{ marginTop: 12 }}>{error}</div>}
          </>
        )}

        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn" type="button" onClick={onClose}>{done ? '关闭' : '取消'}</button>
          {!done && (
            <button
              className="btn primary"
              type="button"
              disabled={submitting || mismatch || (isOffline && !note.trim())}
              onClick={pay}
            >
              {submitting ? '提交中…' : isOffline ? '提交转账声明' : '沙箱支付'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
