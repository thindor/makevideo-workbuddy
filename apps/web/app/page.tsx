'use client';

import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';

interface DisplayPlan {
  id: string;
  name: string;
  price: string;
  unit: string;
  credits: string;
  desc: string;
  featured?: boolean;
}
interface HomeVideo {
  title: string;
  subtitle: string;
  description: string;
  badge: string;
  url: string;
}

const FALLBACK_PLANS: DisplayPlan[] = [
  { id: 'basic', name: '基础版', price: '¥59', unit: '/ 月', credits: '6,000 积分 / 月', desc: '适合刚开始把文章复用成视频的作者' },
  { id: 'pro', name: '进阶版', price: '¥99', unit: '/ 月', credits: '10,000 积分 / 月', desc: '适合每周稳定更新多条视频的创作者', featured: true },
  { id: 'max', name: '专业版', price: '¥199', unit: '/ 月', credits: '21,000 积分 / 月', desc: '适合高频生产和小型内容团队' },
];

const DESC_BY_CODE: Record<string, string> = {
  BASIC: '适合刚开始把文章复用成视频的作者',
  PRO: '适合每周稳定更新多条视频的创作者',
  MAX: '适合高频生产和小型内容团队',
};

const steps = [
  { n: '01', title: '粘贴文章', desc: '公众号链接或正文都可以，先确认正文版本与来源。' },
  { n: '02', title: '确认口播与分镜', desc: '原文朗读或 AI 改编稿，逐镜查看画面与原文依据。' },
  { n: '03', title: '生成并导出', desc: 'Skill、B-roll、文生视频逐镜选择，一键合成 MP4 与字幕。' },
];

function priceText(cents: unknown): string | null {
  const n = Number(cents);
  if (!Number.isFinite(n)) return null;
  const value = n / 100;
  return Number.isInteger(value) ? `¥${value.toLocaleString('zh-CN')}` : `¥${value.toFixed(2)}`;
}

function normalizePlans(raw: unknown): DisplayPlan[] {
  const root = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : (root.items ?? root.plans ?? root.data ?? []);
  if (!Array.isArray(list)) return [];

  return (list as unknown[])
    .map((entry, index) => {
      const plan = (entry ?? {}) as Record<string, unknown>;
      const rawTiers = Array.isArray(plan.tiers) ? plan.tiers : [];
      const tiers = rawTiers.map((item) => (item ?? {}) as Record<string, unknown>);
      const tier = tiers.find((item) => Boolean(item.isDefault)) ?? tiers[0];
      const rawPrices = (tier?.prices ?? {}) as Record<string, unknown>;
      const price = priceText(rawPrices.MONTHLY)
        ?? priceText(rawPrices.monthly)
        ?? priceText(rawPrices.priceCny)
        ?? priceText(rawPrices.price);
      const credits = Number(tier?.monthlyCredits ?? tier?.credits ?? 0);
      const code = String(plan.code ?? '');

      return {
        id: String(plan.id ?? code ?? index),
        name: String(plan.name ?? code ?? '套餐'),
        price: price ?? '—',
        unit: '/ 月',
        credits: credits > 0 ? `${credits.toLocaleString('zh-CN')} 积分 / 月` : '按档位发放积分',
        desc: DESC_BY_CODE[code] ?? '按套餐获得积分，用积分驱动整条制作流程。',
        featured: index === 1,
      };
    })
    .slice(0, 3);
}

export default function HomePage() {
  const [plans, setPlans] = useState<DisplayPlan[]>(FALLBACK_PLANS);
  const [note, setNote] = useState('价格加载中…');
  const [videos, setVideos] = useState<HomeVideo[]>([]);
  const heroVideo = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    apiRequest<unknown>('/catalog/plans')
      .then((raw) => {
        const parsed = normalizePlans(raw);
        if (parsed.length) {
          setPlans(parsed);
          setNote('价格来自实时套餐配置，更多档位与账期请见定价页');
        } else {
          setNote('暂无公开套餐，以下为参考价格');
        }
      })
      .catch(() => {
        setNote('当前显示参考价格，实际价格以定价页为准');
      });

    apiRequest<HomeVideo[]>('/public/home-videos')
      .then((rows) => setVideos(Array.isArray(rows) ? rows : []))
      .catch(() => setVideos([]));
  }, []);

  useEffect(() => {
    void heroVideo.current?.play().catch(() => undefined);
  }, [videos]);

  return (
    <main className="page home-page">
      <div className="home-glow home-glow-a" />
      <div className="home-glow home-glow-b" />
      <div className="wrap">
        <section className="hero hero-split">
          <div className="hero-copy">
            <span className="tag">公众号内容复用 · AI Agent 工作台</span>
            <h1>一篇文章<br /><span className="hero-accent">直接变成能发布的视频</span></h1>
            <p>不用学剪辑。系统生成口播稿和分镜草稿，你逐镜确认画面，剩下的交给系统完成。</p>
            <div className="hero-actions">
              <a className="btn primary grad-bg" href="/register">免费开始</a>
              <a className="btn" href="#demo">看看做出来的效果</a>
            </div>
            <div className="hero-meta">
              <span><b>24</b> 个画面 Skill</span>
              <span><b>逐镜</b> 可确认可修改</span>
              <span><b>MP4</b> 一键导出</span>
            </div>
          </div>
          <div className="hero-stage">
            {videos[0] ? (
              <>
                <div className="hero-phone">
                  <video ref={heroVideo} src={videos[0].url} muted loop autoPlay playsInline preload="auto" />
                </div>
                <span className="float-chip chip-a">口播稿已生成</span>
                <span className="float-chip chip-b">第 8 镜画面确认中</span>
                <span className="float-chip chip-c">字幕同步完成</span>
              </>
            ) : (
              <div className="hero-phone hero-phone-empty">
                <span>演示视频准备中</span>
              </div>
            )}
          </div>
        </section>

        <div className="flow-marquee" aria-hidden="true">
          <div className="flow-track">
            {[0, 1].map((copy) => (
              <span key={copy}>文章 → 口播稿 → 配音 → 分镜 → Skill 画面 → 成片 →&nbsp;</span>
            ))}
          </div>
        </div>

        <section className="section" id="demo">
          <div className="row-between" style={{ alignItems: 'flex-end' }}>
            <div>
              <h2>看看它能做出什么</h2>
              <p className="sub">下面都是平台真实渲染出的画面，不是静态示意图。</p>
            </div>
            <a className="link small" href="/register">自己做一个 →</a>
          </div>
          {videos.length === 0 ? (
            <div className="demo-empty">演示视频即将上线，先在后台上传几条，官网会自动展示。</div>
          ) : (
            <div className="demo-grid">
              {videos.map((video, index) => (
                <article className="demo-card" key={`${video.title}-${index}`}>
                  <video
                    src={video.url}
                    controls
                    playsInline
                    muted
                    loop
                    autoPlay
                    preload="auto"
                    onLoadedData={(e) => { void e.currentTarget.play().catch(() => undefined); }}
                  />
                  <div className="demo-body">
                    {video.badge && <span className="badge">{video.badge}</span>}
                    <h3>{video.title}</h3>
                    {video.subtitle && <p className="demo-sub">{video.subtitle}</p>}
                    {video.description && <p className="small muted">{video.description}</p>}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="section">
          <h2>三步出片</h2>
          <p className="sub">每一步都保留版本，改了文稿可以回到上一步重来。</p>
          <div className="grid cols-3">
            {steps.map((step) => (
              <div className="card reveal-card" key={step.n}>
                <div className="icon">{step.n}</div>
                <h3>{step.title}</h3>
                <p>{step.desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="section">
          <h2>为什么不是简单的图文成片</h2>
          <p className="sub">关键画面要能解释内容，而不是把整段文字贴成静态卡片。</p>
          <div className="grid cols-3">
            <div className="card reveal-card">
              <div className="icon">核</div>
              <h3>原文可追溯</h3>
              <p>AI 新增的主张会被标记，方便发布前核对事实。</p>
            </div>
            <div className="card reveal-card">
              <div className="icon">控</div>
              <h3>逐镜可改</h3>
              <p>每个镜头单独选择 Skill、自己的素材或生成式画面。</p>
            </div>
            <div className="card reveal-card">
              <div className="icon">稳</div>
              <h3>任务可恢复</h3>
              <p>失败阶段保留结果，积分预占与结算有账本可查。</p>
            </div>
          </div>
        </section>

        <section className="section">
          <div className="row-between" style={{ alignItems: 'flex-end' }}>
            <div>
              <h2>套餐与积分</h2>
              <p className="sub">月付、季付、年付可选；套餐内积分当月有效，可随时加购积分包。</p>
            </div>
            <a className="link small" href="/pricing">查看全部套餐 →</a>
          </div>
          <p className="xsmall muted" style={{ margin: '-8px 0 20px' }}>{note}</p>
          <div className="grid cols-3">
            {plans.map((plan) => (
              <div className={`card plan reveal-card${plan.featured ? ' featured' : ''}`} key={plan.id}>
                <h3>{plan.name}</h3>
                <div className="plan-price">{plan.price}<small> {plan.unit}</small></div>
                <p>{plan.credits}</p>
                <p style={{ marginTop: 8 }}>{plan.desc}</p>
                <a className="btn primary" href="/pricing">选择{plan.name}</a>
              </div>
            ))}
          </div>
        </section>

        <section className="section">
          <div className="row-between" style={{ alignItems: 'flex-end' }}>
            <h2>常见问题</h2>
            <a className="link small" href="/faq">更多帮助 →</a>
          </div>
          <div className="faq" style={{ marginTop: 16 }}>
            <details><summary>可以直接用公众号链接吗？</summary><p>可以粘贴链接，也可以直接粘贴正文。链接解析失败时建议改用正文，避免卡住流程。</p></details>
            <details><summary>AI 改编会不会改变我的观点？</summary><p>关键句会标注原文依据；无法映射的内容会标成“模型新增”，由你确认后再进入配音。</p></details>
            <details><summary>视频里的素材有版权吗？</summary><p>用户上传素材需要自行确认使用权。平台不把生成结果承诺为已获版权许可。</p></details>
          </div>
        </section>
      </div>
    </main>
  );
}
