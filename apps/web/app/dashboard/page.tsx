'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { DashboardShell } from './_components/Shell';
import { BuyCredits } from './_components/BuyCredits';

interface Project {
  id: string;
  title: string;
  stage: string;
  scriptMode: string;
  aspectRatio: string;
  updatedAt: string;
}

const stageLabel: Record<string, string> = {
  DRAFT: '草稿', IMPORTING: '解析中', CONTENT_PENDING: '口播稿', AUDIO_PENDING: '配音',
  STORYBOARD_PENDING: '分镜', READY_TO_RENDER: '待合成', RENDERING: '合成中',
  QC_PENDING: '质检中', COMPLETED: '已完成', PARTIAL_FAILED: '部分失败',
};

function tone(stage: string) {
  if (stage === 'COMPLETED') return 'ok';
  if (stage === 'PARTIAL_FAILED') return '';
  return 'wait';
}

interface CurrentPlan {
  name?: string;
  status?: string;
  expiresAt?: string;
}

function DashboardContent() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [credits, setCredits] = useState<number | null>(null);
  const [plan, setPlan] = useState<CurrentPlan | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void apiRequest<Project[]>('/projects').then(setProjects).catch((e: Error) => setError(e.message));
    void apiRequest<{ availableCredits: number }>('/credits/balance')
      .then((c) => setCredits(c.availableCredits))
      .catch(() => undefined);
    // 套餐信息容错读取：失败仅隐藏该卡片，不影响主展示
    void apiRequest<CurrentPlan | null>('/subscriptions/current')
      .then((res) => setPlan(res ?? null))
      .catch(() => setPlan(null));
  }, []);

  return (
    <main className="page">
      <div className="wrap">
        {error && <div className="notice" style={{ background: '#fdecec', color: '#a12d2d', borderColor: '#f5c2c2' }}>数据加载失败：{error}。请先注册/登录。</div>}
        <section className="section" style={{ marginTop: 0 }}>
          <h2>工作台概览</h2>
          <p className="sub">从文章到成片：解析 → 口播稿 → 配音 → 分镜 → 合成。</p>
          <div className="grid cols-4">
            <div className="card">
              <div className="metric-label">可用积分</div>
              <div className="metric">{credits ?? '—'}</div>
              <div className="trend">可用于生成与导出</div>
            </div>
            <div className="card">
              <div className="metric-label">项目总数</div>
              <div className="metric">{projects.length}</div>
              <div className="trend">全部项目</div>
            </div>
            <div className="card">
              <div className="metric-label">已完成成片</div>
              <div className="metric">{projects.filter((p) => p.stage === 'COMPLETED').length}</div>
              <div className="trend">可下载 MP4</div>
            </div>
            <div className="card">
              <div className="metric-label">当前套餐</div>
              <div className="metric" style={{ fontSize: 22 }}>
                {plan ? (plan.name ?? '有效套餐') : '未开通'}
              </div>
              <div className="trend">
                {plan
                  ? `${plan.status === 'ACTIVE' ? '生效中' : (plan.status ?? '状态未知')}${plan.expiresAt ? ` · 至 ${new Date(plan.expiresAt).toLocaleDateString('zh-CN')}` : ''}`
                  : '前往定价页开通'}
              </div>
            </div>
          </div>
        </section>

        <section className="section">
          <h2>快捷入口</h2>
          <p className="sub">常用操作一步直达。</p>
          <div className="grid cols-3">
            <div className="card">
              <div className="metric-label">继续创作</div>
              <h3 style={{ margin: '8px 0' }}>制作工作台</h3>
              <p className="sub">导入文章，生成口播稿、配音与分镜。</p>
              <a className="btn primary" href="/dashboard/workbench">进入工作台</a>
            </div>
            <div className="card">
              <div className="metric-label">积分补充</div>
              <h3 style={{ margin: '8px 0' }}>购买积分包</h3>
              <p className="sub">有效套餐用户可加购当月积分。</p>
              <BuyCredits label="购买积分" className="btn primary" onDone={() => {
                void apiRequest<{ availableCredits: number }>('/credits/balance')
                  .then((c) => setCredits(c.availableCredits))
                  .catch(() => undefined);
              }} />
            </div>
            <div className="card">
              <div className="metric-label">素材管理</div>
              <h3 style={{ margin: '8px 0' }}>素材库</h3>
              <p className="sub">上传图片与视频，用于分镜 B-roll。</p>
              <a className="btn" href="/dashboard/assets">打开素材库</a>
            </div>
          </div>
        </section>

        <section className="section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div>
              <h2>我的项目</h2>
              <p className="sub">点击继续编辑，进度会自动保存。</p>
            </div>
            <div className="row dash-project-actions" style={{ gap: 8 }}>
              <a className="btn ghost" href="/dashboard/projects">查看全部</a>
              <a className="btn primary" href="/dashboard/workbench">+ 新建项目</a>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>项目</th><th>当前阶段</th><th>画幅</th><th>更新时间</th><th>操作</th></tr>
              </thead>
              <tbody>
                {projects.length === 0 && (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted)', padding: 32 }}>还没有项目，点击右上角「新建项目」开始</td></tr>
                )}
                {projects.map((project) => (
                  <tr key={project.id}>
                    <td>{project.title}</td>
                    <td><span className={`status ${tone(project.stage)}`}>{stageLabel[project.stage] ?? project.stage}</span></td>
                    <td>{project.aspectRatio === 'RATIO_9_16' ? '竖屏 9:16' : '横屏 16:9'}</td>
                    <td>{new Date(project.updatedAt).toLocaleString('zh-CN', { hour12: false })}</td>
                    <td><a className="btn ghost" href={`/dashboard/workbench?id=${project.id}`}>继续编辑</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}

export default function DashboardPage() {
  return <DashboardShell bare><DashboardContent /></DashboardShell>;
}
