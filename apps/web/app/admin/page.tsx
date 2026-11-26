'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

interface SeriesPoint {
  date: string;
  orders?: number;
  revenueCny?: number;
  tasks?: number;
  failedTasks?: number;
  newUsers?: number;
  creditsGranted?: number;
}
interface Dashboard {
  generatedAt?: string;
  counts?: {
    users?: number; activeSubscriptions?: number; pendingOrders?: number; projects?: number;
    successfulExports?: number; runningTasks?: number; failedTasks?: number;
  };
  credits?: { granted?: number; consumed?: number; reversed?: number; unused?: number };
  timeseries?: SeriesPoint[];
  users?: number;
  activeSubscriptions?: number;
  pendingOrders?: number;
  projects?: number;
  exports?: number;
  runningTasks?: number;
  failedTasks?: number;
  revenueCny?: number;
  creditsGranted?: number;
  creditsConsumed?: number;
  creditsUnused?: number;
  series?: SeriesPoint[];
}

type MetricKey = 'orders' | 'newUsers' | 'tasks' | 'failedTasks' | 'creditsGranted' | 'revenueCny';

const METRICS: { key: MetricKey; label: string }[] = [
  { key: 'orders', label: '订单数' },
  { key: 'revenueCny', label: '收入(分)' },
  { key: 'newUsers', label: '新增用户' },
  { key: 'tasks', label: '任务数' },
  { key: 'failedTasks', label: '失败任务' },
  { key: 'creditsGranted', label: '净发放积分' },
];

function fmtDate(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}

/** 真正的走势图：连续时间轴 + 折线 + 面积，数据点不足时也能看出形状。 */
function TrendChart({ points, metric, label }: { points: SeriesPoint[]; metric: MetricKey; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1000;
  const H = 260;
  const PAD = { left: 56, right: 20, top: 20, bottom: 34 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const values = points.map((p) => Number(p[metric] ?? 0));
  const max = Math.max(1, ...values);
  const coord = values.map((value, i) => ({
    x: PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW),
    y: PAD.top + plotH - (value / max) * plotH,
    value,
    date: points[i].date,
  }));
  const line = coord.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = coord.length
    ? `M ${coord[0].x.toFixed(1)} ${(PAD.top + plotH).toFixed(1)} L ${coord.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')} L ${coord[coord.length - 1].x.toFixed(1)} ${(PAD.top + plotH).toFixed(1)} Z`
    : '';
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const active = hover !== null && hover >= 0 && hover < coord.length ? coord[hover] : null;
  const tipW = 150;
  const tipX = active ? Math.min(W - tipW - 8, Math.max(8, active.x - tipW / 2)) : 0;
  const tipY = active ? Math.max(6, Math.min(H - 58, active.y - 56)) : 0;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    if (!coord.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    let nearest = 0;
    let best = Infinity;
    coord.forEach((p, i) => {
      const d = Math.abs(p.x - x);
      if (d < best) { best = d; nearest = i; }
    });
    setHover(nearest);
  }

  return (
    <div className="trend-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${label}近30天走势图`}
        preserveAspectRatio="none"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="trendArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6d5efc" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#6d5efc" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {ticks.map((t) => {
          const y = PAD.top + plotH - t * plotH;
          return (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="trend-grid" />
              <text x={PAD.left - 10} y={y + 4} textAnchor="end" className="trend-axis">{Math.round(max * t).toLocaleString('zh-CN')}</text>
            </g>
          );
        })}
        {area && <path d={area} fill="url(#trendArea)" />}
        {coord.length > 1 && <polyline points={line} className="trend-line" />}
        {coord.map((p, i) => (
          <g key={p.date}>
            <circle cx={p.x} cy={p.y} r={coord.length > 20 ? 2.6 : 4} className="trend-dot">
              <title>{`${p.date} · ${label} ${p.value.toLocaleString('zh-CN')}`}</title>
            </circle>
            {(i === 0 || i === coord.length - 1 || i % 5 === 0) && (
              <text x={p.x} y={H - 10} textAnchor="middle" className="trend-axis">{p.date.slice(5)}</text>
            )}
          </g>
        ))}
        {active && (
          <g className="trend-hover" pointerEvents="none">
            <line x1={active.x} x2={active.x} y1={PAD.top} y2={PAD.top + plotH} className="trend-cursor" />
            <circle cx={active.x} cy={active.y} r={6} className="trend-dot active" />
            <rect x={tipX} y={tipY} width={tipW} height={46} rx={8} className="trend-tip-bg" />
            <text x={tipX + 12} y={tipY + 19} className="trend-tip-date">{active.date}</text>
            <text x={tipX + 12} y={tipY + 37} className="trend-tip-value">{label} {active.value.toLocaleString('zh-CN')}</text>
          </g>
        )}
      </svg>
      {active && (
        <div className="trend-readout" aria-live="polite">
          {active.date} · {label} <strong>{active.value.toLocaleString('zh-CN')}</strong>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [metric, setMetric] = useState<MetricKey>('orders');
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<Dashboard>('/admin/dashboard')
      .then((res) => {
        setData(res);
        setState('ok');
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, []);

  const counts = data?.counts ?? {};
  const credits = data?.credits ?? {};
  const series = (data?.timeseries ?? data?.series ?? []).slice(-30);
  const values = series.map((point) => Number(point[metric] ?? 0));
  const sum = values.reduce((total, value) => total + value, 0);
  const currentLabel = METRICS.find((item) => item.key === metric)?.label ?? metric;

  const stats = [
    { label: '用户总数', value: counts.users ?? data?.users, sub: '全部注册账号', accent: true },
    { label: '有效订阅', value: counts.activeSubscriptions ?? data?.activeSubscriptions, sub: '当前生效套餐' },
    { label: '待核账订单', value: counts.pendingOrders ?? data?.pendingOrders, sub: '需要人工处理' },
    { label: '项目总数', value: counts.projects ?? data?.projects, sub: '未删除项目' },
    { label: '成功导出', value: counts.successfulExports ?? data?.exports, sub: '合成成功的成片' },
    { label: '运行中任务', value: counts.runningTasks ?? data?.runningTasks, sub: '正在执行' },
    { label: '失败任务', value: counts.failedTasks ?? data?.failedTasks, sub: '需要关注' },
    { label: '累计收入', value: data?.revenueCny !== undefined ? `¥${(data.revenueCny / 100).toLocaleString('zh-CN')}` : undefined, sub: '已支付订单金额' },
    { label: '已发放积分', value: credits.granted ?? data?.creditsGranted, sub: '累计发放总额' },
    { label: '已消耗积分', value: credits.consumed ?? data?.creditsConsumed, sub: '累计实际消费' },
    { label: '未使用积分', value: credits.unused ?? data?.creditsUnused, sub: '仍有效的额度' },
    { label: '数据更新时间', value: data?.generatedAt ? fmtDate(data.generatedAt).slice(11) : undefined, sub: data?.generatedAt ? fmtDate(data.generatedAt).slice(0, 10) : '' },
  ];

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>运营概览</h1>
          <p>平台核心经营指标与近 30 天趋势，数据来自真实业务库。</p>
        </div>
        {data?.generatedAt && <span className="small muted">更新于 {fmtDate(data.generatedAt)}</span>}
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载运营数据…</div>}
      {state === 'error' && <div className="error-box">概览数据加载失败：{error}。请确认你以管理员身份登录。</div>}

      {state === 'ok' && data && (
        <>
          <div className="stat-grid">
            {stats.map((stat) => (
              <div className={`stat-card ${stat.accent ? 'accent' : ''}`} key={stat.label}>
                <div className="label">{stat.label}</div>
                <div className="value" style={{ fontSize: stat.value && String(stat.value).length > 8 ? 20 : undefined }}>
                  {stat.value ?? '—'}
                </div>
                <div className="sub">{stat.sub}</div>
              </div>
            ))}
          </div>

          <section className="section">
            <div className="row-between" style={{ marginBottom: 16 }}>
              <div>
                <h2>近 30 天趋势</h2>
                <p className="sub">按日统计，合计 {sum.toLocaleString('zh-CN')}</p>
              </div>
              <div className="tabs-inline">
                {METRICS.map((item) => (
                  <button key={item.key} type="button" className={metric === item.key ? 'active' : ''} onClick={() => setMetric(item.key)}>{item.label}</button>
                ))}
              </div>
            </div>
            {series.length === 0 ? (
              <div className="state-box">暂无趋势数据。</div>
            ) : (
              <div className="panel chart-panel">
                <TrendChart points={series} metric={metric} label={currentLabel} />
                <div className="chart-foot">
                  <span><i className="legend-line" /> {currentLabel}（按日）</span>
                  <span>最高 {Math.max(1, ...values).toLocaleString('zh-CN')} · 合计 {sum.toLocaleString('zh-CN')}</span>
                </div>
              </div>
            )}
          </section>

          <section className="section">
            <div className="card row-between">
              <div>
                <h3>快捷操作</h3>
                <p>前往各管理模块处理具体业务。</p>
              </div>
              <div className="row" style={{ flex: '0 0 auto', flexWrap: 'wrap' }}>
                <a className="btn" href="/admin/orders">订单核账</a>
                <a className="btn" href="/admin/plans">套餐管理</a>
                <a className="btn primary" href="/admin/users">用户管理</a>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}
