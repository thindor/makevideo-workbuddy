'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { apiRequest } from '../../../lib/api';
import DataTable, { type Column, type Row, type RowAction } from '../_components/DataTable';
import Modal from '../_components/Modal';

const STATUS: Record<string, string> = {
  PENDING_PAYMENT: '待支付', PENDING_MANUAL_REVIEW: '待核账', PAID: '已支付',
  EXPIRED: '已过期', CANCELLED: '已取消', REFUNDED: '已退款', RECONCILE_ERROR: '核账异常',
};
const PROVIDER: Record<string, string> = { ALIPAY: '支付宝', WECHAT_PAY: '微信支付', OFFLINE_TRANSFER: '线下转账' };
const KIND: Record<string, string> = { SUBSCRIPTION: '开通', RENEWAL: '续费', CREDIT_PACK: '积分包', UPGRADE: '升级' };

interface CurrentUser {
  role: string;
  email: string;
}

function fmt(value: unknown) {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false });
}

function money(value: unknown) {
  return `¥${(Number(value ?? 0) / 100).toLocaleString('zh-CN')}`;
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field" style={{ marginBottom: 12 }}>
      <label className="small muted" style={{ marginBottom: 4 }}>{label}</label>
      <div className="small">{children ?? '—'}</div>
    </div>
  );
}

export default function AdminOrdersPage() {
  const [role, setRole] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [detail, setDetail] = useState<Row | null>(null);
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    apiRequest<CurrentUser>('/auth/me')
      .then((user) => setRole(user.role))
      .catch(() => setRole(''));
  }, []);

  async function openDetail(row: Row) {
    setDetail(null);
    setDetailError('');
    setDetailState('loading');
    try {
      const res = await apiRequest<Row>(`/admin/orders/${row.id}`);
      setDetail(res);
      setDetailState('idle');
    } catch (err) {
      setDetailError((err as Error).message);
      setDetailState('error');
    }
  }

  const columns: Column[] = [
    { key: 'orderNo', label: '订单号', nowrap: true },
    { key: 'kind', label: '类型', render: (row) => KIND[row.kind] ?? row.kind },
    { key: 'amountCny', label: '金额', nowrap: true, render: (row) => money(row.amountCny) },
    { key: 'provider', label: '支付方式', render: (row) => PROVIDER[row.provider] ?? row.provider },
    {
      key: 'status',
      label: '状态',
      render: (row) => {
        const tone = row.status === 'PAID' ? 'ok' : row.status === 'REFUNDED' || row.status === 'RECONCILE_ERROR' ? 'danger' : 'wait';
        return <span className={`badge ${tone}`}>{STATUS[row.status] ?? row.status}</span>;
      },
    },
    { key: 'createdAt', label: '下单时间', nowrap: true, render: (row) => fmt(row.createdAt) },
    {
      key: 'ops',
      label: '操作',
      nowrap: true,
      render: (row) => (
        <div className="row-actions">
          <button className="mini-btn" type="button" onClick={() => openDetail(row)}>详情</button>
        </div>
      ),
    },
  ];

  const actions: RowAction[] = [
    {
      label: '核账通过',
      tone: 'primary',
      show: (row) => row.status === 'PENDING_MANUAL_REVIEW',
      fields: [{ key: 'reviewNote', label: '核账备注（必填）', type: 'textarea', required: true, placeholder: '例如：已核对银行到账信息' }],
      run: (row, values) => apiRequest(`/admin/orders/${row.id}/confirm-manual`, {
        method: 'POST', body: JSON.stringify({ reviewNote: values.reviewNote.trim() }),
      }),
    },
    {
      label: '退款',
      tone: 'danger',
      show: (row) => role === 'SUPER_ADMIN' && row.status === 'PAID',
      fields: [{ key: 'reason', label: '退款原因（必填）', type: 'textarea', required: true, placeholder: '例如：用户申请且符合退款原则' }],
      run: (row, values) => apiRequest(`/admin/orders/${row.id}/refund`, {
        method: 'POST', body: JSON.stringify({ reason: values.reason.trim() }),
      }),
    },
  ];

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>订单核账</h1>
          <p>核对线下转账声明、处理异常订单。核账备注与退款原因均为必填，退款仅超级管理员可操作。</p>
        </div>
        <span className="small muted">当前角色：{role || '加载中…'}</span>
      </div>

      <DataTable
        key={refreshKey}
        endpoint="/admin/orders"
        columns={columns}
        actions={actions}
        supportsKeyword={false}
        statusOptions={Object.entries(STATUS).map(([value, label]) => ({ value, label }))}
        emptyText="暂无订单数据"
      />

      {detailState !== 'idle' && (
        <Modal title="订单详情" onClose={() => setDetail(null)} wide>
          {detailState === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载订单详情…</div>}
          {detailState === 'error' && <div className="error-box">加载失败：{detailError}</div>}
        </Modal>
      )}

      {detail && (
        <Modal title={`订单详情 · ${detail.orderNo}`} onClose={() => setDetail(null)} wide>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px' }}><Item label="订单号">{detail.orderNo}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="订单类型">{KIND[detail.kind] ?? detail.kind}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="订单状态"><span className="badge">{STATUS[detail.status] ?? detail.status}</span></Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="金额">{money(detail.amountCny)}</Item></div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 200px' }}><Item label="支付方式">{PROVIDER[detail.provider] ?? detail.provider}</Item></div>
            <div style={{ flex: '1 1 200px' }}><Item label="交易号">{detail.providerTransactionId || '—'}</Item></div>
            <div style={{ flex: '1 1 160px' }}><Item label="计费周期">{detail.period || '—'}</Item></div>
            <div style={{ flex: '1 1 160px' }}>
              <Item label="积分">
                {detail.creditPack
                  ? `积分包 ${Number(detail.creditPack.credits ?? 0).toLocaleString('zh-CN')} 积分`
                  : detail.tier
                    ? `档位 ${Number(detail.tier.monthlyCredits ?? 0).toLocaleString('zh-CN')} 积分/月`
                    : detail.plan
                      ? detail.plan.name
                      : '—'}
              </Item>
            </div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 240px' }}><Item label="所属用户">{detail.workspace?.owner?.email || '—'}</Item></div>
            <div style={{ flex: '1 1 240px' }}><Item label="工作区">{detail.workspace?.name || detail.workspaceId || '—'}</Item></div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 200px' }}><Item label="下单时间">{fmt(detail.createdAt)}</Item></div>
            <div style={{ flex: '1 1 200px' }}><Item label="支付时间">{fmt(detail.paidAt)}</Item></div>
            <div style={{ flex: '1 1 200px' }}><Item label="过期时间">{fmt(detail.expiresAt)}</Item></div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 200px' }}><Item label="核账人">{detail.reviewedBy || '—'}</Item></div>
            <div style={{ flex: '1 1 200px' }}><Item label="核账时间">{fmt(detail.reviewedAt)}</Item></div>
            <div style={{ flex: '1 1 200px' }}><Item label="退款时间">{fmt(detail.refundedAt)}</Item></div>
          </div>
          <div className="field">
            <label className="small muted" style={{ marginBottom: 4 }}>核账备注</label>
            <div className="small">{detail.reviewNote || '—'}</div>
          </div>
          <div className="field">
            <label className="small muted" style={{ marginBottom: 4 }}>退款原因</label>
            <div className="small">{detail.refundReason || '—'}</div>
          </div>
          <div className="field">
            <label className="small muted" style={{ marginBottom: 4 }}>价格快照</label>
            <div className="small muted" style={{ wordBreak: 'break-all' }}>{JSON.stringify(detail.priceSnapshot ?? null)}</div>
          </div>
          <div className="row">
            <button className="btn" type="button" onClick={() => setDetail(null)}>关闭</button>
          </div>
        </Modal>
      )}
    </>
  );
}
