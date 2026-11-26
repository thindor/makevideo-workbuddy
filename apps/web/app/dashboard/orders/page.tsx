'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';
import { BuyCredits } from '../_components/BuyCredits';
import {
  PayOrderModal,
  PROVIDER_LABEL,
  ORDER_KIND_LABEL,
  ORDER_STATUS,
  fmtDate,
  snapshotValue,
  yuan,
  type Order,
} from '../_components/PaymentFlow';

interface OrderResponse {
  items: Order[];
  total: number;
  page: number;
  pageSize: number;
}

/** presentOrder 当前未返回交易号；保留可选字段做容错，沙箱支付按后端规则派生展示。 */
function transactionNo(order: Order): string {
  const extra = order as Order & { transactionId?: string | null; providerTransactionId?: string | null };
  return extra.transactionId ?? extra.providerTransactionId ??
    (order.status === 'PAID' && order.isSandbox ? `SANDBOX-${order.orderNo}` : '—');
}

function OrdersContent() {
  const [data, setData] = useState<OrderResponse>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [payTarget, setPayTarget] = useState<Order | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<Order | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(() => {
    setState('loading');
    const query = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (status) query.set('status', status);
    apiRequest<OrderResponse>(`/orders?${query.toString()}`)
      .then((res) => {
        setData({
          items: Array.isArray(res?.items) ? res.items : [],
          total: Number(res?.total ?? 0),
          page: Number(res?.page ?? page),
          pageSize: Number(res?.pageSize ?? 20),
        });
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [page, status]);

  useEffect(() => { load(); }, [load]);

  function toggleDetail(order: Order) {
    if (expanded === order.id) {
      setExpanded(null);
      setDetail(null);
      return;
    }
    setExpanded(order.id);
    setDetail(order);
    setDetailLoading(true);
    apiRequest<Order>(`/orders/${order.id}`)
      .then(setDetail)
      .catch(() => undefined)
      .finally(() => setDetailLoading(false));
  }

  const totalPages = Math.max(1, Math.ceil(data.total / (data.pageSize || 20)));

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>订单</h1>
          <p>查看套餐、积分包与线下转账订单的支付状态，支持沙箱支付与购买积分包。</p>
        </div>
        <div className="row">
          <BuyCredits onDone={load} label="购买积分包" />
          <a className="btn" href="/pricing">获取套餐</a>
        </div>
      </div>

      <div className="toolbar">
        <select className="select" style={{ maxWidth: 220 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">全部状态</option>
          {Object.entries(ORDER_STATUS).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </select>
        <span className="small muted">共 {data.total} 笔订单</span>
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载订单…</div>}
      {state === 'error' && (
        <div className="state-box">
          订单暂时无法加载：{error}
          <div style={{ marginTop: 14 }}><button className="btn" type="button" onClick={load}>重试</button></div>
        </div>
      )}
      {state === 'ok' && data.items.length === 0 && (
        <div className="state-box">
          还没有订单。{status ? '试试切换其他状态。' : '前往定价页选择适合的套餐。'}
          <div style={{ marginTop: 14 }}><a className="btn primary" href="/pricing">查看套餐</a></div>
        </div>
      )}

      {state === 'ok' && data.items.length > 0 && (
        <>
          <div className="table-wrap table-scroll">
            <table>
              <thead>
                <tr><th>订单号</th><th>类型</th><th>套餐 / 内容</th><th>金额</th><th>支付方式</th><th>状态</th><th>下单时间</th><th>操作</th></tr>
              </thead>
              <tbody>
                {data.items.map((order) => {
                  const canPay = order.status === 'PENDING_PAYMENT' || order.status === 'PENDING_MANUAL_REVIEW';
                  const credits = snapshotValue(order, 'credits');
                  return (
                    <Fragment key={order.id}>
                      <tr>
                        <td className="small nowrap">
                          {order.orderNo}
                          {order.isSandbox && <div className="xsmall muted">沙箱订单</div>}
                          {order.transferNote && <div className="xsmall muted">已声明转账</div>}
                        </td>
                        <td>{ORDER_KIND_LABEL[order.kind] ?? order.kind}</td>
                        <td className="small">
                          {snapshotValue(order, 'planName') !== '—' ? snapshotValue(order, 'planName') : snapshotValue(order, 'name')}
                          {credits !== '—' && <div className="muted xsmall">{credits} 积分</div>}
                        </td>
                        <td className="nowrap">¥{yuan(order.amountCny)}</td>
                        <td>{PROVIDER_LABEL[order.provider] ?? order.provider}</td>
                        <td><span className={`badge ${ORDER_STATUS[order.status]?.tone ?? 'gray'}`}>{ORDER_STATUS[order.status]?.label ?? order.status}</span></td>
                        <td className="small muted nowrap">{fmtDate(order.createdAt)}</td>
                        <td className="nowrap">
                          <div className="row" style={{ gap: 6 }}>
                            {canPay && (
                              <button
                                className="mini-btn primary"
                                type="button"
                                onClick={() => setPayTarget(order)}
                              >
                                立即支付
                              </button>
                            )}
                            <button className="mini-btn" type="button" onClick={() => toggleDetail(order)}>
                              {expanded === order.id ? '收起' : '详情'}
                            </button>
                          </div>
                        </td>
                      </tr>
                      {expanded === order.id && detail && (
                        <tr>
                          <td colSpan={8} style={{ background: 'var(--surface-soft)' }}>
                            <div className="panel" style={{ margin: 0, boxShadow: 'none' }}>
                              <div className="row-between" style={{ marginBottom: 10 }}>
                                <h3 style={{ fontSize: 16, margin: 0 }}>订单详情 · {detail.orderNo}</h3>
                                {detailLoading && <span className="xsmall muted"><i className="spin" /> 刷新中</span>}
                              </div>
                              <div className="table-wrap" style={{ border: 0 }}>
                                <table>
                                  <tbody>
                                    <tr><th style={{ width: 160 }}>订单金额</th><td>¥{yuan(Number(detail.amountCny))}</td></tr>
                                    <tr><th>积分 / 内容</th><td>
                                      {snapshotValue(detail, 'credits') !== '—'
                                        ? `${snapshotValue(detail, 'credits')} 积分`
                                        : (snapshotValue(detail, 'planName') !== '—' ? snapshotValue(detail, 'planName') : '—')}
                                    </td></tr>
                                    <tr><th>支付方式</th><td>{PROVIDER_LABEL[detail.provider] ?? detail.provider}</td></tr>
                                    <tr><th>交易号</th><td className="small muted">{transactionNo(detail)}</td></tr>
                                    <tr><th>订单状态</th><td><span className={`badge ${ORDER_STATUS[detail.status]?.tone ?? 'gray'}`}>{ORDER_STATUS[detail.status]?.label ?? detail.status}</span></td></tr>
                                    <tr><th>创建时间</th><td>{fmtDate(detail.createdAt)}</td></tr>
                                    <tr><th>支付时间</th><td>{fmtDate(detail.paidAt)}</td></tr>
                                    <tr><th>过期时间</th><td>{fmtDate(detail.expiresAt)}</td></tr>
                                    {detail.transferNote && <tr><th>转账说明</th><td className="small muted">{detail.transferNote}</td></tr>}
                                    {detail.reviewNote && <tr><th>核账备注</th><td className="small muted">{detail.reviewNote}</td></tr>}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="pagination">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
              <span className="small muted">第 {page} / {totalPages} 页</span>
              <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          )}
        </>
      )}

      {payTarget && (
        <PayOrderModal
          order={payTarget}
          onClose={() => setPayTarget(null)}
          onChanged={load}
        />
      )}
    </>
  );
}

export default function OrdersPage() {
  return <DashboardShell><OrdersContent /></DashboardShell>;
}
