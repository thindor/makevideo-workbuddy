'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';
import { BuyCredits } from '../_components/BuyCredits';

interface Batch {
  id: string;
  type: string;
  remainingCredits: number;
  expiresAt: string;
}
interface Balance {
  availableCredits: number;
  batches: Batch[];
}
interface LedgerEntry {
  id: string;
  type: string;
  amount: number;
  balanceAfter: number;
  reason: string | null;
  reference: string | null;
  createdAt: string;
}

const TYPE_LABEL: Record<string, string> = {
  GRANT: '发放', RESERVE: '预占', SETTLE: '结算', RELEASE: '退回',
  EXPIRE: '过期', REVERSE: '冲正', MANUAL_ADJUST: '人工调整',
};
const BATCH_LABEL: Record<string, string> = {
  SUBSCRIPTION_MONTHLY: '套餐月度发放', CREDIT_PACK: '积分包', MANUAL_ADJUSTMENT: '人工调整',
};

function fmtDate(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}
function fmtDay(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('zh-CN');
}
function amountTone(type: string) {
  if (type === 'RESERVE' || type === 'EXPIRE') return 'danger';
  if (type === 'GRANT' || type === 'RELEASE') return 'ok';
  return 'gray';
}

function CreditsContent() {
  const [balance, setBalance] = useState<Balance | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      apiRequest<Balance>('/credits/balance'),
      apiRequest<LedgerEntry[]>('/credits/ledger'),
    ])
      .then(([b, l]) => {
        setBalance(b);
        setLedger(Array.isArray(l) ? l : []);
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, []);

  const batches = balance?.batches ?? [];
  const soonest = [...batches].sort((a, b) => +new Date(a.expiresAt) - +new Date(b.expiresAt))[0];
  const lastReserve = ledger.find((entry) => entry.type === 'RESERVE');
  const grouped = batches.reduce<Record<string, number>>((acc, batch) => {
    acc[batch.type] = (acc[batch.type] ?? 0) + batch.remainingCredits;
    return acc;
  }, {});
  const hasSubscription = batches.some((b) => b.type === 'SUBSCRIPTION_MONTHLY');
  const now = Date.now();
  const expiringSoon = batches.filter((b) => {
    const time = +new Date(b.expiresAt);
    return !Number.isNaN(time) && time > now && time - now < 7 * 24 * 60 * 60 * 1000;
  });
  const expiringCredits = expiringSoon.reduce((sum, b) => sum + (Number(b.remainingCredits) || 0), 0);

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>积分与账单</h1>
          <p>查看可用积分、来源分项与每一笔流水。积分不是现金、不可提现。</p>
        </div>
        <BuyCredits onDone={() => {
          void Promise.all([
            apiRequest<Balance>('/credits/balance'),
            apiRequest<LedgerEntry[]>('/credits/ledger'),
          ]).then(([b, l]) => { setBalance(b); setLedger(Array.isArray(l) ? l : []); }).catch(() => undefined);
        }} />
      </div>

      {expiringSoon.length > 0 && (
        <div className="notice" style={{ background: '#fff7e8', color: '#8a4b09', borderColor: '#ffd591' }}>
          <strong>积分即将到期提醒：</strong>
          {expiringSoon.map((b) => `${BATCH_LABEL[b.type] ?? b.type} ${Number(b.remainingCredits).toLocaleString('zh-CN')} 积分将于 ${fmtDay(b.expiresAt)} 到期`).join('；')}
          。共 {expiringCredits.toLocaleString('zh-CN')} 积分将在 7 天内清零，请尽快使用。
        </div>
      )}

      {!hasSubscription && state === 'ok' && (
        <div className="notice">
          当前没有检测到有效的订阅套餐积分。积分包仅在存在有效套餐时可加购，
          <a className="link" href="/pricing"> 前往开通套餐 </a>以持续获得每月积分。
        </div>
      )}

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载积分数据…</div>}
      {state === 'error' && <div className="error-box">数据加载失败：{error}。请确认已登录，或稍后重试。</div>}

      {state === 'ok' && balance && (
        <>
          <div className="stat-grid" style={{ marginBottom: 28 }}>
            <div className="stat-card accent">
              <div className="label">可用积分</div>
              <div className="value">{balance.availableCredits.toLocaleString('zh-CN')}</div>
              <div className="sub">可直接用于生成任务</div>
            </div>
            <div className="stat-card">
              <div className="label">即将过期</div>
              <div className="value">{soonest ? soonest.remainingCredits.toLocaleString('zh-CN') : 0}</div>
              <div className="sub">{soonest ? `${BATCH_LABEL[soonest.type] ?? soonest.type} · ${fmtDay(soonest.expiresAt)} 到期` : '暂无即将过期积分'}</div>
            </div>
            <div className="stat-card">
              <div className="label">最近一次预占</div>
              <div className="value">{lastReserve ? Math.abs(lastReserve.amount).toLocaleString('zh-CN') : 0}</div>
              <div className="sub">{lastReserve ? `${fmtDate(lastReserve.createdAt)} · 结算后自动退回差额` : '暂无预占记录'}</div>
            </div>
            <div className="stat-card">
              <div className="label">有效积分批次</div>
              <div className="value">{batches.length}</div>
              <div className="sub">按到期时间优先扣减</div>
            </div>
          </div>

          <section className="section" style={{ marginTop: 0 }}>
            <h2>来源分项</h2>
            <p className="sub">按积分批次类型汇总的剩余额度。</p>
            {Object.keys(grouped).length === 0 ? (
              <div className="state-box">暂无有效积分批次。</div>
            ) : (
              <div className="grid cols-3">
                {Object.entries(grouped).map(([type, credits]) => (
                  <div className="card" key={type}>
                    <div className="metric-label">{BATCH_LABEL[type] ?? type}</div>
                    <div className="metric">{credits.toLocaleString('zh-CN')}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="section">
            <div className="row-between" style={{ marginBottom: 14 }}>
              <div>
                <h2>积分流水</h2>
                <p className="sub">最近 100 笔记录，包含预占、结算、退回与发放。</p>
              </div>
              <a className="btn" href="/pricing">获取积分</a>
            </div>
            {ledger.length === 0 ? (
              <div className="state-box">还没有积分流水。</div>
            ) : (
              <div className="table-wrap table-scroll">
                <table>
                  <thead>
                    <tr><th>类型</th><th>金额</th><th>变动前</th><th>变动后</th><th>关联任务/单号</th><th>时间</th><th>原因</th></tr>
                  </thead>
                  <tbody>
                    {ledger.map((entry) => (
                      <tr key={entry.id}>
                        <td><span className={`badge ${amountTone(entry.type)}`}>{TYPE_LABEL[entry.type] ?? entry.type}</span></td>
                        <td className="nowrap" style={{ color: entry.amount > 0 ? 'var(--success)' : entry.amount < 0 ? '#a12d2d' : undefined, fontWeight: 600 }}>
                          {entry.amount > 0 ? '+' : ''}{entry.amount.toLocaleString('zh-CN')}
                        </td>
                        <td className="nowrap">{(entry.balanceAfter - entry.amount).toLocaleString('zh-CN')}</td>
                        <td className="nowrap">{entry.balanceAfter.toLocaleString('zh-CN')}</td>
                        <td className="small muted nowrap">{entry.reference ?? '—'}</td>
                        <td className="small muted nowrap">{fmtDate(entry.createdAt)}</td>
                        <td className="small muted">{entry.reason ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

export default function CreditsPage() {
  return <DashboardShell><CreditsContent /></DashboardShell>;
}
