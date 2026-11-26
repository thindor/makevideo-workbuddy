'use client';

import { Suspense, memo, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';

type Stage =
  | 'DRAFT' | 'IMPORTING' | 'CONTENT_PENDING' | 'AUDIO_PENDING'
  | 'STORYBOARD_PENDING' | 'READY_TO_RENDER' | 'RENDERING'
  | 'QC_PENDING' | 'COMPLETED' | 'PARTIAL_FAILED';

interface Candidate {
  id: string;
  source: string;
  assetId: string | null;
  status: string;
  inPointMs: number | null;
  outPointMs: number | null;
  playbackRate: number | null;
  prompt: {
    skillCode?: string; modelCode?: string; prompt?: string;
    reason?: string; inputs?: Record<string, unknown>; quality?: string; confidence?: number;
    visualSpec?: VisualSpec;
  } | null;
  asset?: { id: string; name: string; mimeType: string } | null;
}

interface AgentVisualResult {
  ok: boolean;
  plan?: { skillCode: string; reason: string; inputs: Record<string, unknown>; confidence: number };
  assetId?: string;
  candidateId?: string;
  previewUrl?: string;
  error?: string;
}

interface VisualSpec {
  subject?: string; action?: string; data?: string; relation?: string;
  emphasis?: string; anchor?: string; icon?: string; reason?: string;
}

interface Shot {
  id: string;
  ordinal: number;
  scriptText: string;
  startMs: number;
  endMs: number;
  targetDurationMs: number;
  spec: {
    subject?: string; action?: string; onScreenText?: string; recommendedSource?: string;
    recommendationReason?: string; skillCode?: string; skillReason?: string;
    skillInputs?: Record<string, unknown>; visualSpec?: VisualSpec;
    anchorOk?: boolean; numberGrounding?: boolean; diversityAdjusted?: boolean;
  };
  sourceReference: string | null;
  confirmed: boolean;
  candidates: Candidate[];
}

interface Paragraph { kind: string; text: string; sourceReference?: string | null; markedAsModelAdded?: boolean }

interface ArticlePreview {
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  contentText: string;
  charCount: number;
  images: string[];
  videos: string[];
  inlineImages: number;
}

interface ImportMediaItem { assetId: string; sourceUrl: string }
interface ImportMeta {
  source?: string;
  sourceUrl?: string | null;
  hasFormatting?: boolean;
  charCount?: number;
  importedImages?: ImportMediaItem[];
  importedVideos?: ImportMediaItem[];
  importWarnings?: string[];
  importedAt?: string;
}

interface IngestMediaResult {
  images: Array<{ assetId: string; name: string; mimeType: string; sizeBytes: number; sourceUrl: string }>;
  videos: Array<{ assetId: string; name: string; mimeType: string; sizeBytes: number; sourceUrl: string }>;
  warnings: string[];
  skipped: { inlineImages: number; duplicates: number; unsupported: number };
}

interface ProjectDetail {
  id: string;
  title: string;
  stage: Stage;
  aspectRatio: string;
  scripts: Array<{ id: string; version: number; content: { paragraphs: Paragraph[] } }>;
  audios: Array<{ id: string; version: number; durationMs: number }>;
  shots: Shot[];
  tasks: Array<{ id: string; type: string; status: string; errorMessage: string | null; createdAt: string; updatedAt?: string }>;
  articleSource?: { sourceType: string; url: string | null; title: string; metadata?: ImportMeta | null };
}

interface Preflight {
  passed: boolean;
  issues: Array<{ shotOrdinal?: number; reason: string }>;
  shotCount: number;
  durationSec: number;
  estimate: { renderCredits: number; availableCredits: number; enough: boolean };
}

/** 工作台轮询用的轻量进度快照；只有 revision 变化时才拉全量详情。 */
interface ProjectProgress {
  revision: string;
  stage: Stage;
  progress: number;
  activeTask: { id: string; type: string; status: string; createdAt: string; updatedAt: string } | null;
  failedTask: { id: string; type: string; errorCode: string | null; errorMessage: string | null; createdAt: string } | null;
  queuePosition: number;
  scriptVersion: number;
  audioVersion: number;
  shotCount: number;
  confirmedCount: number;
  hasOutput: boolean;
  updatedAt: string;
}

interface VisualQcReport {
  overall: number; fitScore: number; diversityScore: number; defectScore: number;
  metrics: { shotCount: number; anchorHit: number; numberGrounded: number; iconCovered: number; maxSkillStreak: number; confirmedCount: number };
  issues: Array<{ shotOrdinal: number; type: string; message: string }>;
}

interface Asset { id: string; name: string; mimeType: string; status: string; licenseDeclared: boolean }

const stageLabel: Record<Stage, string> = {
  DRAFT: '草稿', IMPORTING: '解析文章中', CONTENT_PENDING: '待生成口播稿', AUDIO_PENDING: '待生成配音',
  STORYBOARD_PENDING: '待生成分镜', READY_TO_RENDER: '待合成', RENDERING: '合成中',
  QC_PENDING: '待质检', COMPLETED: '已完成', PARTIAL_FAILED: '部分失败',
};

const sourceLabel: Record<string, string> = {
  SKILL: '信息图 Skill', BROLL: '自有素材 B-roll', VIDEO_MODEL: '文生视频',
};

/** 异步任务的中文名 + 进行中提示，用于「正在做什么」的进度反馈，消除用户焦虑 */
const taskLabel: Record<string, { name: string; doing: string; hint: string }> = {
  ARTICLE_ANALYZE: { name: '解析文章', doing: '正在理解文章内容', hint: '提取主题、结构和关键信息，通常 10–30 秒' },
  SCRIPT_GENERATE: { name: '生成口播稿', doing: '正在改写为口播稿', hint: '把文章改写成适合朗读的口播稿，通常 20–60 秒' },
  TTS_FULL: { name: '合成配音', doing: '正在合成配音', hint: '长文会分段合成后拼接，通常 1–3 分钟' },
  STORYBOARD_PLAN: { name: '规划分镜', doing: '正在规划分镜', hint: '为每个镜头匹配画面与时长' },
  SKILL_RUN: { name: '生成画面', doing: '正在生成分镜画面', hint: '逐镜渲染信息图，通常 30–90 秒' },
  BROLL_PROCESS: { name: '处理素材', doing: '正在处理 B-roll 素材', hint: '裁剪并匹配视频片段' },
  VIDEO_GENERATE: { name: '生成视频', doing: '正在生成视频片段', hint: '文生视频较慢，请耐心等待' },
  RENDER: { name: '合成视频', doing: '正在渲染合成视频', hint: '把配音与画面合成成片，通常 1–3 分钟' },
  TTS_PREVIEW: { name: '试听音色', doing: '正在生成试听音频', hint: '合成几秒钟的试听片段' },
};

/** 根据 stage 推断当前该给用户看哪句「正在做」，即使任务列表暂时为空也有话可说 */
const stageDoing: Partial<Record<Stage, string>> = {
  IMPORTING: '正在解析文章',
  CONTENT_PENDING: '正在准备口播稿',
  AUDIO_PENDING: '正在准备配音',
  STORYBOARD_PENDING: '正在准备分镜',
  RENDERING: '正在合成视频',
  QC_PENDING: '正在整理成片',
};

// 参考界面的 4 步：0 文章与口播 / 1 配音与音色 / 2 分镜与画面 / 3 合成与导出
/** 这些阶段即使短暂没有活跃任务，也说明系统仍在推进，轮询不能停。 */
const IN_FLIGHT_STAGES: Stage[] = [
  'IMPORTING', 'CONTENT_PENDING', 'AUDIO_PENDING', 'STORYBOARD_PENDING', 'RENDERING', 'QC_PENDING',
];

const stepIndex: Record<Stage, number> = {
  DRAFT: 0, IMPORTING: 0, CONTENT_PENDING: 0, AUDIO_PENDING: 1,
  STORYBOARD_PENDING: 2, READY_TO_RENDER: 2, RENDERING: 3,
  QC_PENDING: 3, COMPLETED: 3, PARTIAL_FAILED: 2,
};

interface SkillItem { code: string; name: string; version: string; inputDocs?: Record<string, string> }
const SKILL_LABELS: Record<string, string> = {
  'narrative.explainer': '交互机制动态讲解',
  'layout.title_card': '标题卡片',
  'data_chart.bar_chart': '交互式数据对比图',
  'data_chart.line_chart': '折线趋势图',
  'data_chart.number_counter': '数字滚动计数',
  'layout.chapter_card': '章节过渡卡',
  'layout.compare': '左右对比卡',
  'layout.flow_steps': '流程步骤图',
  'layout.subtitle_card': '逐句字幕卡',
  'layout.vertical_subtitle': '竖屏重点字幕',
  'layout.quote_card': '金句引用卡',
  'layout.timeline': '时间轴',
  'layout.vertical_card': '竖屏数字卡',
  'layout.ui_showcase': '产品界面展示',
  'cinematic.program_film': '程序化城市电影',
  'cinematic.lighthouse': '灯塔实体短片',
  'cinematic.wire_film': '线框生长实体',
};

/**
 * 浏览器 HTTP/1.1 每域名连接数有限（常见 6 个）。渲染类长请求一旦并发，
 * 后续的保存/切换请求就会排队，表现为「按钮点了没反应」。
 * 这里给长请求加一个 3 并发闸门，普通小请求不受影响。
 */
const MAX_HEAVY_REQUESTS = 3;
let heavyInFlight = 0;
const heavyWaiters: Array<() => void> = [];
async function withHeavyLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (heavyInFlight >= MAX_HEAVY_REQUESTS) {
    await new Promise<void>((resolve) => heavyWaiters.push(resolve));
  }
  heavyInFlight += 1;
  try {
    return await fn();
  } finally {
    heavyInFlight -= 1;
    heavyWaiters.shift()?.();
  }
}

function fmtTime(ms: number) {
  const s = Math.round(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function waitedLabel(createdAt: string | undefined, tick: number): string {
  if (!createdAt) return '刚刚开始';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
  // tick 是为了让这个组件每秒重算，避免「已等待」数字卡住不动
  void tick;
  if (sec < 5) return '刚开始，马上就好';
  if (sec < 60) return `已等待 ${sec} 秒`;
  return `已等待 ${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
}

/**
 * 分镜预览视频：一页几十个 MP4 同时 preload 会把页面和连接池拖死。
 * 只有滚进视口才挂 src 并播放，离开视口立刻暂停。
 */
const LazyShotVideo = memo(function LazyShotVideo({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      const visible = Boolean(entries[0]?.isIntersecting);
      setInView(visible);
      if (visible) void el.play().catch(() => undefined);
      else el.pause();
    }, { rootMargin: '80px', threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <video
      ref={ref}
      key={src}
      src={inView ? src : undefined}
      controls
      autoPlay
      loop
      muted
      playsInline
      preload="none"
      className="sc-preview-video"
    />
  );
});

/**
 * 统一的异步进度反馈条：任何阶段只要有任务在排队/运行，就明确告诉用户
 * 「正在做什么、做了多久、失败可重试」，消除等待焦虑。无活跃任务时不渲染。
 */
function TaskProgress({ detail, tick, progress, onRetry, onScriptMissing }: {
  detail: ProjectDetail;
  tick: number;
  progress?: ProjectProgress | null;
  onRetry: (label: string) => void;
  onScriptMissing?: () => void;
}) {
  const active = detail.tasks.find((t) => t.status === 'QUEUED' || t.status === 'RUNNING');
  const failed = detail.tasks.find((t) => t.status === 'FAILED');
  const inFlightStage = ['IMPORTING', 'CONTENT_PENDING', 'AUDIO_PENDING', 'STORYBOARD_PENDING', 'RENDERING'].includes(detail.stage);

  // 失败优先展示：给用户明确原因和重试入口，而不是让他对着进度条干等
  if (failed && !active) {
    const meta = taskLabel[failed.type];
    return (
      <div className="task-progress failed">
        <div className="tp-icon">!</div>
        <div className="tp-body">
          <div className="tp-title">{meta ? `${meta.name}失败` : '上一步处理失败'}</div>
          <div className="tp-desc">{failed.errorMessage || '处理过程中出现问题，请重试。'}</div>
          <button className="btn tiny" onClick={() => onRetry(failed.type)}>↻ 重新执行这一步</button>
        </div>
      </div>
    );
  }

  if (!active) {
    // 没有活跃任务但 stage 仍在中间态：串联任务可能正在经 outbox 投递，给一句安抚
    if (inFlightStage) {
      // 当前阶段若本应有口播稿却还没有，给一个手动兜底按钮：
      // 串联任务经 outbox 投递偶发失败时，用户不至于干等或卡死。
      const needsScript = detail.stage === 'CONTENT_PENDING' && onScriptMissing !== undefined;
      return (
        <div className="task-progress pending">
          <div className="tp-icon"><i className="spin" /></div>
          <div className="tp-body">
            <div className="tp-title">{stageDoing[detail.stage] ?? '系统正在处理'}</div>
            <div className="tp-desc">任务已提交，正在排队执行，页面会自动更新结果。</div>
            {needsScript && (
              <button className="btn tiny" style={{ marginTop: 10 }} onClick={onScriptMissing}>长时间没反应？手动生成口播稿</button>
            )}
          </div>
        </div>
      );
    }
    return null;
  }

  const meta = taskLabel[active.type];
  const doing = meta?.doing ?? stageDoing[detail.stage] ?? '正在处理';
  const hint = meta?.hint ?? '完成后页面会自动进入下一步';
  const percent = progress?.progress ?? 0;
  const queueNote = progress && progress.queuePosition > 1
    ? ` · 队列前方还有 ${progress.queuePosition - 1} 个任务`
    : '';
  return (
    <div className="task-progress running">
      <div className="tp-icon"><i className="spin" /></div>
      <div className="tp-body">
        <div className="tp-title">{doing}<span className="tp-dots">...</span></div>
        <div className="tp-bar"><span style={{ width: `${Math.max(4, Math.min(100, percent))}%` }} /></div>
        <div className="tp-desc">{hint}</div>
        <div className="tp-foot"><span className="tp-pulse" />{waitedLabel(active.createdAt, tick)} · 整体进度 {percent}%{queueNote} · 完成后自动进入下一步</div>
      </div>
    </div>
  );
}

/** 渲染前的画面体检：把「画得对不对」量化出来，分数低就提示去改，不靠用户肉眼碰运气。 */
function VisualQcPanel({ qc }: { qc: VisualQcReport | null }) {
  if (!qc) return null;
  const tone = qc.overall >= 80 ? 'ok' : qc.overall >= 60 ? 'warn' : 'bad';
  return (
    <div className={`qc-panel ${tone}`}>
      <div className="qc-head">
        <strong>画面质检 {qc.overall} 分</strong>
        <span>{qc.metrics.shotCount} 镜 · 锚点命中 {qc.metrics.anchorHit} · 数字有据 {qc.metrics.numberGrounded} · 图标覆盖 {qc.metrics.iconCovered}</span>
      </div>
      <div className="qc-scores">
        <div><span>贴合分</span><b>{qc.fitScore}</b></div>
        <div><span>多样性</span><b>{qc.diversityScore}</b></div>
        <div><span>缺陷分</span><b>{qc.defectScore}</b></div>
      </div>
      {qc.issues.length > 0 && (
        <ul className="qc-issues">
          {qc.issues.slice(0, 6).map((issue, i) => (
            <li key={i}>{issue.shotOrdinal ? `第 ${issue.shotOrdinal} 镜：` : ''}{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 粘贴富文本时做的轻量清洗：移除脚本/样式/危险属性，保留 h/p/list/strong/em/img/video/iframe 等结构与媒体地址。
 * 公众号常见的 data-src 懒加载图，这里补成 src，后端才能抓到。
 * 注意：后端只把 HTML 当文本提取正文与媒体 URL，不会渲染，因此不存在存储型注入风险。
 */
function sanitizePastedHtml(raw: string): string {
  if (typeof document === 'undefined' || !raw) return raw;
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  doc.querySelectorAll('script,style,object,embed,link,meta').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    Array.from(el.attributes).forEach((attr) => {
      if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
      if (attr.name === 'srcdoc') el.removeAttribute(attr.name);
    });
  });
  doc.querySelectorAll('img').forEach((img) => {
    if (!img.getAttribute('src')) {
      const lazy = img.getAttribute('data-src') || img.getAttribute('data-original');
      if (lazy) img.setAttribute('src', lazy);
    }
    img.removeAttribute('data-src');
    img.removeAttribute('data-original');
  });
  return doc.body.innerHTML;
}

function WorkbenchInner() {
  const searchParams = useSearchParams();
  const [projectId, setProjectId] = useState<string | null>(searchParams.get('id'));
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // 分步页面：0 文案口播 / 1 配音 / 2 分镜 / 3 合成。确认一步才进入下一步。
  const [activeStep, setActiveStep] = useState(0);
  const [inputMode, setInputMode] = useState<'url' | 'paste'>('url');
  const [input, setInput] = useState({ title: '', content: '', html: '', sourceUrl: '', aspectRatio: 'RATIO_9_16', scriptMode: 'AI_ADAPTED' });
  const [preview, setPreview] = useState<ArticlePreview | null>(null);
  const [fetching, setFetching] = useState(false);
  const [importMedia, setImportMedia] = useState<IngestMediaResult | null>(null);
  const richRef = useRef<HTMLDivElement | null>(null);
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const paraRefs = useRef<Array<HTMLTextAreaElement | null>>([]);
  const [activeShot, setActiveShot] = useState(0);
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [qc, setQc] = useState<VisualQcReport | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [shotDraft, setShotDraft] = useState<{ scriptText: string; subject: string; action: string; onScreenText: string } | null>(null);
  // 卡片式分镜：每镜独立可编辑草稿，按 shot id 存储
  const [drafts, setDrafts] = useState<Record<string, { scriptText: string; subject: string; action: string; onScreenText: string }>>({});
  const [anchorDraft, setAnchorDraft] = useState<Record<string, string>>({});
  const [previewAudio, setPreviewAudio] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // 已生成的完整配音：走签名 URL 播放。之前配音页只显示静态波形，
  // 用户点完「生成完整配音」看不到任何音频，误以为没生成——这是必须展示的成果。
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioVersion, setAudioVersion] = useState(0);
  const [agentVisual, setAgentVisual] = useState<AgentVisualResult | null>(null);
  // 每个镜头的真实画面预览（Skill 渲染后的 MP4 地址），按 shotId 存避免切换串台。
  // 生成后立刻能在本镜预览区播放，而不是只显示一句文字。
  const [visualByShot, setVisualByShot] = useState<Record<string, AgentVisualResult>>({});
  const visualAbortRef = useRef<Record<string, AbortController>>({});
  // 🔴 Skill 选择必须按镜头独立存储：之前用全局 agentVisual.plan.skillCode 兜底，
  // 改一镜的 skill 会调 setAgentVisual 改全局状态，导致所有没规划 skill 的镜头一起变。
  const [skillByShot, setSkillByShot] = useState<Record<string, string>>({});
  const [skillReasonByShot, setSkillReasonByShot] = useState<Record<string, string>>({});
  const [planningSkills, setPlanningSkills] = useState(false);
  const plannedSkillShots = useRef<Set<string>>(new Set()); // 已自动规划过的镜头，避免重复调 Agent
  const planningAbortRef = useRef(new AbortController());
  const [agentInputs, setAgentInputs] = useState<Record<string, unknown> | null>(null);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [brollShotId, setBrollShotId] = useState<string | null>(null); // 正在为哪一镜选 B-roll
  const [voice, setVoice] = useState('longanhuan_v3.1');
  const [rate, setRate] = useState(1.0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // 每次提交新任务后 +1，重新打开轮询（轮询空闲时会自动停，避免常驻请求）。
  const [pollNonce, setPollNonce] = useState(0);
  const [progress, setProgress] = useState<ProjectProgress | null>(null);
  const revisionRef = useRef<string | null>(null);
  // 每秒滴答一次，用于「已等待 N 秒」的实时显示；只在有任务进行中时才真正更新
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      clearInterval(id);
      // 离开页面时取消还在跑的画面渲染，别让结果写进已卸载的组件
      Object.values(visualAbortRef.current).forEach((controller) => controller.abort());
    };
  }, []);

  // 官方 qwen-audio-3.1-tts-flash 全部系统音色；性别与特点来自阿里云音色列表，
  // 男声基频已实测校验。按用途分组，40+ 音色不至于挤成一个超长下拉。
  // 注意：不要用不存在的 longwan_v3.1，服务端会静默兜底成默认女声。
  const VOICE_GROUPS = [
    {
      name: '多语种 / 方言（可切方言外语）',
      voices: [
        { code: 'longanhuan_v3.1', label: '龙安欢 · 女（自然亲切；重庆话/宁波话/韩语/印尼语）' },
        { code: 'longanlingxin_v3.1', label: '龙安灵心 · 女（温柔；云南话/陕西话/上海话/法语/意大利语）' },
        { code: 'longanfengyue_v3.1', label: '龙安风悦 · 女（清新；东北话/越南语/日语）' },
        { code: 'xunanchuan_v3.1', label: '许南川 · 男（磁性低沉；甘肃话/东北话/法语/葡萄牙语）' },
      ],
    },
    {
      name: '精品中文 · 男声',
      voices: [
        { code: 'anmingyuan_v3.1', label: '安明远 · 男（清亮自然，旁白/有声书）' },
        { code: 'huozhuoshi_v3.1', label: '霍拙石 · 男（清亮，有声书/广告）' },
        { code: 'longshu_v3.1', label: '龙书 · 男（沉稳磁性，新闻播报）' },
        { code: 'longcheng_v3.1', label: '龙橙 · 男（智慧磁性，社交陪伴）' },
        { code: 'longze_v3.1', label: '龙泽 · 男（温暖元气自然）' },
        { code: 'longshao_v3.1', label: '龙邵 · 男（积极元气）' },
        { code: 'longhao_v3.1', label: '龙浩 · 男（多情忧郁）' },
        { code: 'longjin_v3.1', label: '龙津 · 男（优雅温润，诗词朗诵）' },
        { code: 'longnan_v3.1', label: '龙楠 · 男（睿智，有声书）' },
        { code: 'longshuo_v3.1', label: '龙硕 · 男（博才干练，新闻播报）' },
        { code: 'longtian_v3.1', label: '龙天 · 男（磁性理智）' },
        { code: 'longxiaocheng_v3.1', label: '龙小诚 · 男（磁性低音）' },
        { code: 'longlaotie_v3.1', label: '龙老铁 · 男（东北直率，方言）' },
        { code: 'andi_v3.1', label: '安迪 · 男（ABC口音，语音助手）' },
      ],
    },
    {
      name: '精品中文 · 女声',
      voices: [
        { code: 'yuxiaoyun_v3.1', label: '于小云 · 女（元气亲切自然，旁白/广告）' },
        { code: 'qiaoxiaojiao_v3.1', label: '乔小娇 · 女（俏丽可爱，有声书/客服）' },
        { code: 'xiaxiaochen_v3.1', label: '夏小晨 · 女（元气明亮，广告/有声书）' },
        { code: 'wenhuaiqing_v3.1', label: '温怀清 · 女（清亮柔和，儿童故事/新闻）' },
        { code: 'anxiaolan_v3.1', label: '安小岚 · 女（清甜纯净，旁白/新闻）' },
        { code: 'xieshurou_v3.1', label: '谢舒柔 · 女（柔和自然知性，有声书/旁白）' },
        { code: 'baiqinglan_v3.1', label: '白清岚 · 女（明亮清纯，语音助手/客服）' },
        { code: 'xuyuyuan_v3.1', label: '许玉远 · 女（知性成熟质感，新闻/旁白）' },
        { code: 'anruorou_v3.1', label: '安若柔 · 女（气声知性，旁白）' },
        { code: 'wenhuaizhi_v3.1', label: '闻怀之 · 女（稳重成熟，有声书/新闻）' },
        { code: 'xiaoxingzhi_v3.1', label: '萧行之 · 女（端庄贵气，新闻/有声书）' },
        { code: 'guyunshu_v3.1', label: '顾云舒 · 女（成熟稳重，音乐电台/有声书）' },
        { code: 'yeqinghe_v3.1', label: '叶清禾 · 女（亲切温柔，有声书/广告）' },
        { code: 'yunhuanhuan_v3.1', label: '云欢欢 · 女（高亢热情，有声书/旁白）' },
        { code: 'xuxiaoqiao_v3.1', label: '徐小俏 · 女（自然俏皮，有声书/旁白）' },
        { code: 'baianran_v3.1', label: '白安然 · 女（低沉浑厚气声，配音讲解/旁白）' },
        { code: 'xuyanchu_v3.1', label: '许言初 · 女（沉稳磁性，新闻/有声书）' },
        { code: 'yezhiqing_v3.1', label: '叶知晴 · 女（轻快自然，儿童故事）' },
        { code: 'anyuqing_v3.1', label: '安语晴 · 女（甜妹，旁白/新闻）' },
        { code: 'linxiaoling_v3.1', label: '林小灵 · 女（甜妹，语音助手）' },
        { code: 'longfeifei_v3.1', label: '龙菲菲 · 女（甜妹，社交陪伴）' },
        { code: 'longjing_v3.1', label: '龙婧 · 女（质感沉稳，新闻播报）' },
        { code: 'longqiang_v3.1', label: '龙嫱 · 女（浪漫风情，社交陪伴）' },
        { code: 'longyan_v3.1', label: '龙颜 · 女（温暖自然亲切）' },
        { code: 'longxiaobai_v3.1', label: '龙小白 · 女（磁性质感，新闻播报）' },
        { code: 'longyue_v3.1', label: '龙悦 · 女（温暖磁性，有声书）' },
      ],
    },
    {
      name: '童声 / 英文',
      voices: [
        { code: 'longke_v3.1', label: '龙可 · 童声（懵懂）' },
        { code: 'loongbella_v3.1', label: 'Bella · 女（中英双语）' },
        { code: 'Emily_v3.1', label: 'Emily · 女（英式英语）' },
        { code: 'Luna_v3.1', label: 'Luna · 女（英式英语）' },
        { code: 'Eric_v3.1', label: 'Eric · 男（英式英语）' },
        { code: 'Luca_v3.1', label: 'Luca · 男（英式英语）' },
        { code: 'Abby_v3.1', label: 'Abby · 女（美式英语）' },
        { code: 'Annie_v3.1', label: 'Annie · 女（美式英语）' },
        { code: 'Ava_v3.1', label: 'Ava · 女（美式英语）' },
        { code: 'Beth_v3.1', label: 'Beth · 女（美式英语）' },
      ],
    },
  ];
  const VOICES = VOICE_GROUPS.flatMap((g) => g.voices);

  async function previewVoice(voice: string) {
    setPreviewing(true);
    setError('');
    try {
      const r = await apiRequest<{ audioBase64: string; format: string; durationMs: number }>('/projects/tts:preview', {
        method: 'POST',
        body: JSON.stringify({ text: '投资的第一原则是保住本金，稳健比高速更重要。', voice }),
      });
      setPreviewAudio(`data:audio/${r.format};base64,${r.audioBase64}`);
    } catch (e) {
      setError(`音色试听失败：${(e as Error).message}`);
    } finally {
      setPreviewing(false);
    }
  }

  const lastAudioIdRef = useRef<string | null>(null);
  const refresh = useCallback(async (id: string) => {
    const d = await apiRequest<ProjectDetail>(`/projects/${id}`);
    setDetail(d);
    // 配音生成是异步的：任务完成后这里会突然出现 audio，换取签名 URL 后
    // 配音卡片立刻显示可播放的音频成果，而不是让用户对着静态波形干等。
    const audio = d.audios[0];
    if (audio?.id && audio.id !== lastAudioIdRef.current) {
      lastAudioIdRef.current = audio.id;
      try {
        const u = await apiRequest<{ url: string | null }>(`/projects/${id}/url?kind=audio`);
        setAudioUrl(u.url);
        setAudioVersion(audio.version);
      } catch {
        setAudioUrl(null);
      }
    } else if (!audio) {
      lastAudioIdRef.current = null;
      setAudioUrl(null);
    }
    const script = d.scripts[0];
    if (script?.content?.paragraphs) setParagraphs(script.content.paragraphs);
    // 刷新页面后从 metadata 还原媒体统计，避免数据只存在于内存里
    const meta = d.articleSource?.metadata;
    if (meta && (meta.importedImages || meta.importedVideos)) {
      setImportMedia({
        images: (meta.importedImages ?? []).map((i) => ({ ...i, name: '', mimeType: '', sizeBytes: 0 })),
        videos: (meta.importedVideos ?? []).map((v) => ({ ...v, name: '', mimeType: '', sizeBytes: 0 })),
        warnings: meta.importWarnings ?? [],
        skipped: { inlineImages: 0, duplicates: 0, unsupported: 0 },
      });
    }
    return d;
  }, []);

  // 切换项目时按该项目真实阶段停在对应步骤（不再固定回第一步），
  // 之后用户自己往前/往后翻步骤不再被轮询打断。
  useEffect(() => {
    if (!projectId) {
      setDetail(null);
      setProgress(null);
      revisionRef.current = null;
      return;
    }
    let cancelled = false;
    void refresh(projectId).then((d) => {
      if (!cancelled) setActiveStep(stepIndex[d.stage] ?? 0);
    }).catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [projectId, refresh]);

  /**
   * 轻量轮询：每 2.5 秒只取进度快照（几个计数 + revision），
   * 只有 revision 真的变了才拉全量 detail。渲染长任务期间不再反复
   * 传输全部 shots/candidates 和换取签名地址，页面也不会整体抖动。
   */
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    let busy = false;
    const pollOnce = async () => {
      if (busy || cancelled) return;
      busy = true;
      try {
        const p = await apiRequest<ProjectProgress>(`/projects/${projectId}/progress`);
        if (cancelled) return;
        setProgress(p);
        if (revisionRef.current !== null && p.revision !== revisionRef.current) {
          revisionRef.current = p.revision;
          await refresh(projectId);
        } else if (revisionRef.current === null) {
          revisionRef.current = p.revision;
        }
        // 中间态即使某一刻没有活跃任务（outbox 投递有延迟）也要继续轮询，
        // 否则页面会卡在「正在准备…」不再更新。
        const inFlight = Boolean(p.activeTask) || IN_FLIGHT_STAGES.includes(p.stage);
        if (!inFlight && pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch { /* ignore transient */ } finally {
        busy = false;
      }
    };
    void pollOnce();
    pollRef.current = setInterval(() => { void pollOnce(); }, 2500);
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [projectId, pollNonce, refresh]);

  // 镜头切换时载入可编辑草稿，并恢复该镜已生成的 Agent 画面规划
  useEffect(() => {
    // 按 shot id 补齐每镜草稿（卡片式分镜用）
    if (detail?.shots?.length) {
      setDrafts((prev) => {
        const next = { ...prev };
        for (const s of detail.shots) {
          if (!next[s.id]) {
            next[s.id] = {
              scriptText: s.scriptText,
              subject: s.spec?.subject ?? '',
              action: s.spec?.action ?? '',
              onScreenText: s.spec?.onScreenText ?? '',
            };
          }
        }
        return next;
      });
      // 初次进入分镜：把每镜自动规划的 skill 灌进按镜头 state（不动用户已手改的）。
      // 已有规划用 candidate.prompt.skillCode；没有的留给下面的自动规划 effect 逐镜补。
      setSkillByShot((prev) => {
        const next = { ...prev };
        for (const s of detail.shots) {
          if (next[s.id]) continue; // 用户改过或已规划，保留
          // 优先用已落库的 skill（刷新不丢），其次用自动分镜 candidate 里的规划
          const code = s.spec?.skillCode ?? s.candidates?.find((x) => x.status === 'READY' && x.source === 'SKILL')?.prompt?.skillCode;
          if (code) {
            next[s.id] = code;
            plannedSkillShots.current.add(s.id); // 已有值，无需再自动规划
            const reason = s.candidates?.find((x) => x.status === 'READY')?.prompt?.reason;
            if (reason) setSkillReasonByShot((r) => ({ ...r, [s.id]: reason }));
          }
        }
        return next;
      });
    }
    const s = detail?.shots?.[activeShot];
    if (s) {
      setShotDraft({
        scriptText: s.scriptText,
        subject: s.spec?.subject ?? '',
        action: s.spec?.action ?? '',
        onScreenText: s.spec?.onScreenText ?? '',
      });
      const c = s.candidates?.find((x) => x.status === 'READY' && x.source === 'SKILL');
      const resolvedSkill = skillByShot[s.id] ?? c?.prompt?.skillCode ?? 'narrative.explainer';
      if (c?.prompt?.inputs) {
        setAgentInputs(c.prompt.inputs);
        setAgentVisual({
          ok: true,
          plan: {
            skillCode: resolvedSkill,
            reason: skillReasonByShot[s.id] ?? c.prompt.reason ?? '',
            inputs: c.prompt.inputs,
            confidence: 1,
          },
        });
      } else {
        setAgentInputs(null);
        setAgentVisual(null);
      }
    }
  }, [detail?.shots, activeShot]);

  /**
   * 初次进入分镜页：对还没有规划 skill 的镜头，逐镜调用 Agent 按该镜文案特点自动选 skill。
   * 只规划一次（ref 去重），且只填还没有值的镜头——用户手动改过的不会被覆盖。
   */
  useEffect(() => {
    if (!detail?.shots?.length || !projectId || activeStep !== 2) return;
    const missing = detail.shots.filter(
      (s) => !skillByShot[s.id] && !plannedSkillShots.current.has(s.id),
    );
    if (!missing.length) return;
    // 标记正在规划，避免 detail 刷新时重复发起
    missing.forEach((s) => plannedSkillShots.current.add(s.id));
    planningAbortRef.current.abort();
    planningAbortRef.current = new AbortController();
    const controller = planningAbortRef.current;
    setPlanningSkills(true);
    // 🔴 单次 HTTP 批量规划：服务端内部并发调模型。
    // 之前前端并发十几个 POST，占满浏览器每域名 6 个连接上限，
    // 导致后续的「保存 skill」请求永远排队、页面操作全部卡死。
    void withHeavyLimit(() => apiRequest<{ plans: Array<{ id: string; skillCode: string; reason: string }> }>('/skills/plan-batch', {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({
        title: detail.title,
        projectId, // 服务端规划后直接落库，前端无需再发 N 个保存请求
        items: missing.map((s) => ({ id: s.id, content: `${s.spec?.subject ?? ''} ${s.scriptText}`.trim() })),
      }),
    })).then((res) => {
      if (controller.signal.aborted) return;
      for (const p of res.plans ?? []) {
        if (!p.skillCode) { plannedSkillShots.current.delete(p.id); continue; }
        setSkillByShot((prev) => (prev[p.id] ? prev : { ...prev, [p.id]: p.skillCode }));
        if (p.reason) setSkillReasonByShot((prev) => ({ ...prev, [p.id]: p.reason }));
      }
    }).catch(() => {
      missing.forEach((s) => plannedSkillShots.current.delete(s.id)); // 允许下次重试
    }).finally(() => setPlanningSkills(false));
    // skillByShot 故意不入依赖：只在进入分镜/镜头列表变化时补规划，避免用户改动后重新规划
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.shots, activeStep, projectId]);

  /** 在光标处把一段拆成两段；若光标在两端则按语义（标点/中点）拆。 */
  function splitParagraph(index: number) {
    const p = paragraphs[index];
    if (!p) return;
    const el = paraRefs.current[index];
    const caret = el?.selectionStart ?? -1;
    const text = p.text;
    let pos = caret > 0 && caret < text.length ? caret : -1;
    if (pos < 0) {
      // 找中间偏后的句号/问号/感叹号/分号，没有就用中点
      const punctuation = /[。！？!?；;]/g;
      let last = -1;
      let m: RegExpExecArray | null;
      while ((m = punctuation.exec(text))) {
        if (m.index >= text.length * 0.3) last = m.index + 1;
      }
      pos = last > 0 ? last : Math.ceil(text.length / 2);
    }
    const left = text.slice(0, pos).trim();
    const right = text.slice(pos).trim();
    if (!left || !right) {
      setError('这段太短或光标在两端，无法拆分。请把光标放到要分开的位置。');
      return;
    }
    setError('');
    const next = [...paragraphs];
    // 两段都继承原文可追溯标记；模型新增标记也保留，便于逐段核实
    next.splice(index, 1, { ...p, text: left }, { ...p, text: right });
    setParagraphs(next);
    setNotice('✓ 已拆成两段，记得点「保存修改」');
    paraRefs.current = [];
  }

  /** 删除某一段；至少保留一段，避免空稿。 */
  function deleteParagraph(index: number) {
    if (paragraphs.length <= 1) {
      setError('口播稿至少要保留一段。');
      return;
    }
    setError('');
    setParagraphs(paragraphs.filter((_, i) => i !== index));
    setNotice('✓ 已删除该段，记得点「保存修改」');
    paraRefs.current = [];
  }

  /**
   * 统一操作入口。sync:false 用于纯本地可推断结果的保存动作：
   * 保存后直接改本地 state，不再整页拉 detail，避免镜头列表闪一下、滚动位置丢失。
   */
  async function run(
    action: () => Promise<unknown>,
    label: string,
    successMsg?: string,
    options?: { sync?: boolean; after?: () => void },
  ) {
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (options?.after) options.after();
      // 提交了新的异步任务：重新打开轮询，否则空闲停掉后用户会以为卡住。
      setPollNonce((n) => n + 1);
      if (projectId && options?.sync !== false) {
        await refresh(projectId);
        if (label === '预检') {
          const p = await apiRequest<Preflight>(`/projects/${projectId}/preflight`);
          setPreflight(p);
        }
      }
      // 明确的正反馈：否则用户点了保存/确认完全看不到变化，以为没生效
      setNotice(successMsg ?? `✓ ${label}成功`);
    } catch (e) {
      setError(`${label}失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }

  async function fetchPreview() {
    const url = input.sourceUrl.trim();
    if (!url) {
      setError('请先填写文章链接');
      return;
    }
    setFetching(true);
    setError('');
    try {
      const r = await apiRequest<ArticlePreview>('/ingest/preview', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      setPreview(r);
      setInput((prev) => ({
        ...prev,
        title: prev.title.trim() || r.title,
        content: r.contentText,
      }));
    } catch (e) {
      setError(`抓取失败：${(e as Error).message}`);
    } finally {
      setFetching(false);
    }
  }

  async function createProject() {
    setLoading(true);
    setError('');
    try {
      const isPaste = inputMode === 'paste';
      const pastedHtml = isPaste ? (input.html || richRef.current?.innerHTML || '') : '';
      const pastedText = isPaste
        ? (richRef.current?.innerText ?? input.content ?? '').trim()
        : '';
      const fallbackTitle = isPaste ? '未命名文章' : `链接导入：${input.sourceUrl.trim()}`;
      // 用户在预览框里确认/修改过正文：以改后内容为准，不再让服务端二次抓取覆盖。
      const hasPreview = !isPaste && preview !== null && input.content.trim().length > 0;
      const finalContent = hasPreview ? input.content.trim() : (pastedText || fallbackTitle);
      if (finalContent.length > 20000) {
        setError('正文超过 20000 字上限，请精简后再导入');
        return;
      }

      const body: Record<string, unknown> = {
        title: input.title.trim() || fallbackTitle,
        content: finalContent,
        aspectRatio: input.aspectRatio,
        scriptMode: input.scriptMode,
        ...(hasPreview ? { sourceUrl: input.sourceUrl.trim() } : {}),
      };
      const res = await apiRequest<{ project: { id: string } }>('/projects', { method: 'POST', body: JSON.stringify(body) });
      const pid = res.project.id;
      setProjectId(pid);
      try {
        window.history.replaceState(null, '', `/dashboard/workbench?id=${pid}`);
      } catch { /* ignore */ }

      let ing: { title: string; charCount: number; media: IngestMediaResult };
      if (isPaste) {
        // 富文本导入：保留格式、自动抓图/视频入库
        ing = await apiRequest(`/projects/${pid}/ingest/html`, {
          method: 'POST',
          body: JSON.stringify({ html: pastedHtml, title: input.title.trim() || undefined }),
        });
      } else if (hasPreview) {
        // 预览模式：正文用用户确认后的内容，这里只补抓媒体入库。
        const mediaRes = await apiRequest<{ media: IngestMediaResult }>(`/projects/${pid}/ingest/media`, {
          method: 'POST',
          body: JSON.stringify({ images: preview!.images, videos: preview!.videos, sourceUrl: preview!.url }),
        });
        ing = {
          title: input.title.trim() || preview!.title,
          charCount: finalContent.replace(/\s/g, '').length,
          media: mediaRes.media,
        };
      } else {
        // 未预览：服务端抓取正文与媒体
        ing = await apiRequest(`/projects/${pid}/ingest/url`, {
          method: 'POST', body: JSON.stringify({ url: input.sourceUrl.trim() }),
        });
      }
      setImportMedia(ing.media);
      await refresh(pid);
      const imgCount = ing.media?.images?.length ?? 0;
      const vidCount = ing.media?.videos?.length ?? 0;
      const warnCount = ing.media?.warnings?.length ?? 0;
      const skippedNote = ing.media?.skipped?.inlineImages
        ? `（跳过 ${ing.media.skipped.inlineImages} 张内联图）`
        : '';
      setError('');
      setNotice(
        `✓ 导入成功：${ing.title}（${ing.charCount} 字）。已抓取 ${imgCount} 张图片、${vidCount} 个视频${skippedNote}存入素材库` +
        (warnCount ? `，${warnCount} 项媒体抓取失败请到素材库核对` : '') +
        '。正在自动改写口播稿，下方进度会实时更新。',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  /** 失败任务按类型重试：映射回该步骤的触发端点。 */
  async function retryTask(type: string) {
    if (!projectId) return;
    const label = taskLabel[type]?.name ?? '这一步';
    const endpoint: Record<string, string> = {
      ARTICLE_ANALYZE: `/projects/${projectId}/ingest/url`,
      SCRIPT_GENERATE: `/projects/${projectId}/script:generate`,
      TTS_FULL: `/projects/${projectId}/audio`,
      STORYBOARD_PLAN: `/projects/${projectId}/storyboard:generate`,
      RENDER: `/projects/${projectId}/render`,
    };
    const path = endpoint[type];
    if (!path) {
      setError(`${label}暂不支持一键重试，请按页面提示手动继续。`);
      return;
    }
    await run(async () => {
      // 文章解析重试用已存的 sourceUrl，其余步骤走空 body
      if (type === 'ARTICLE_ANALYZE') {
        const url = detail?.articleSource?.url;
        if (!url) throw new Error('原文链接缺失，请重新导入');
        await apiRequest(path, { method: 'POST', body: JSON.stringify({ url }) });
      } else {
        await apiRequest(path, { method: 'POST', body: JSON.stringify({}) });
      }
    }, `重试${label}`);
  }

  async function getOutputUrl() {
    if (!projectId) return;
    try {
      const res = await apiRequest<{ url: string | null }>(`/projects/${projectId}/url?kind=output`);
      setOutputUrl(res.url);
    } catch (e) { setError((e as Error).message); }
  }

  /** 全片预检（第 3、4 步共用） */
  async function runPreflight() {
    if (!projectId) return;
    await run(async () => {
      const p = await apiRequest<Preflight>(`/projects/${projectId}/preflight`);
      setPreflight(p);
    }, '预检');
  }

  /** 提交合成任务（第 3、4 步共用）：第 4 步也必须能直接触发，否则用户进来只会空等成片 */
  async function startRender() {
    if (!projectId) return;
    await run(async () => {
      const p = preflight ?? await apiRequest<Preflight>(`/projects/${projectId}/preflight`);
      setPreflight(p);
      if (!p.passed) {
        throw new Error(`预检未通过：${p.issues[0]?.reason ?? '存在未完成项'}`);
      }
      return apiRequest(`/projects/${projectId}/render`, { method: 'POST' });
    }, '合成视频', '✓ 已提交合成任务，渲染完成后页面会自动出现成片播放器');
  }

  useEffect(() => {
    if (detail?.stage === 'COMPLETED') void getOutputUrl();
  }, [detail?.stage]);

  /** 进入分镜/合成页时跑一次画面质检，分数低就明确提示去改，不让用户盲合成。 */
  const shotCount = detail?.shots?.length ?? 0;
  useEffect(() => {
    if (!projectId || shotCount === 0 || (activeStep !== 2 && activeStep !== 3)) return;
    let cancelled = false;
    void apiRequest<VisualQcReport>(`/skills/visual-qc?projectId=${projectId}`)
      .then((r) => { if (!cancelled) setQc(r); })
      .catch(() => { if (!cancelled) setQc(null); });
    return () => { cancelled = true; };
  }, [projectId, shotCount, activeStep, progress?.revision]);

  async function loadAssets() {
    try {
      const r = await apiRequest<{ items: Asset[] }>('/assets?pageSize=100&status=READY');
      setAssets(r.items ?? []);
    } catch { setAssets([]); }
  }

  useEffect(() => {
    apiRequest<{ items: SkillItem[] }>('/skills')
      .then((r) => setSkills(r.items ?? []))
      .catch(() => setSkills([]));
  }, []);

  async function confirmAll() {
    const shots = detail?.shots ?? [];
    if (!shots.length || !projectId) return;
    setLoading(true);
    try {
      for (const s of shots) {
        if (!s.confirmed) {
          await apiRequest(`/projects/${projectId}/shots/${s.id}/confirm`, { method: 'POST', body: JSON.stringify({}) });
        }
      }
      // 本地乐观更新：几十个镜头逐个确认不需要重新拉整份详情
      setDetail((prev) => prev ? {
        ...prev,
        shots: prev.shots.map((s) => ({ ...s, confirmed: true })),
      } : prev);
      setNotice(`✓ 已确认全部 ${shots.length} 个镜头`);
    } catch (e) {
      setError(`全部确认失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }

  async function saveShot(shotId?: string) {
    const s = shotId ? detail?.shots?.find((x) => x.id === shotId) : detail?.shots?.[activeShot];
    const draft = shotId ? drafts[shotId] : shotDraft;
    if (!s || !draft || !projectId) return;
    await run(() => apiRequest(`/projects/${projectId}/shots/${s.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        scriptText: draft.scriptText,
        subject: draft.subject,
        action: draft.action,
        onScreenText: draft.onScreenText,
      }),
    }), '保存镜头', undefined, {
      sync: false,
      after: () => setDetail((prev) => prev ? {
        ...prev,
        stage: 'READY_TO_RENDER',
        shots: prev.shots.map((x) => x.id === s.id ? {
          ...x,
          scriptText: draft.scriptText,
          spec: {
            ...x.spec,
            subject: draft.subject,
            action: draft.action,
            onScreenText: draft.onScreenText,
          },
        } : x),
      } : prev),
    });
  }

  /** 锚点是画面出场的触发词，用户可直接改；原值记录进数据飞轮。 */
  async function saveVisualAnchor(shotId: string) {
    const s = detail?.shots?.find((x) => x.id === shotId);
    if (!s || !projectId) return;
    const anchor = (anchorDraft[shotId] ?? s.spec?.visualSpec?.anchor ?? '').trim();
    const original = s.spec?.visualSpec?.anchor ?? '';
    const visualSpec = { ...(s.spec?.visualSpec ?? {}), anchor };
    await run(() => apiRequest(`/projects/${projectId}/shots/${shotId}`, {
      method: 'PATCH',
      body: JSON.stringify({ visualSpec }),
    }), '保存锚点', undefined, {
      sync: false,
      after: () => {
        setDetail((prev) => prev ? {
          ...prev,
          shots: prev.shots.map((x) => x.id === shotId ? {
            ...x,
            spec: { ...x.spec, visualSpec, anchorOk: Boolean(anchor && x.scriptText.includes(anchor)) },
          } : x),
        } : prev);
        void apiRequest('/skills/visual-feedback', {
          method: 'POST',
          body: JSON.stringify({ projectId, shotId, field: 'anchor', original, updated: anchor }),
        }).catch(() => undefined);
      },
    });
  }

  async function chooseSource(source: string) {
    const s = detail?.shots?.[activeShot];
    if (!s || !projectId) return;
    const body: Record<string, unknown> = { source };
    if (source === 'BROLL') {
      if (assets.length === 0) await loadAssets();
      body.assetId = assets[0]?.id;
      if (!body.assetId) { setError('还没有可用素材，请先在「素材库」上传并声明使用权。'); return; }
    }
    await run(() => apiRequest(`/projects/${projectId}/shots/${s.id}/candidate`, {
      method: 'POST', body: JSON.stringify(body),
    }), '切换画面来源');
  }

  async function chooseBrollAsset(assetId: string) {
    const s = detail?.shots?.[activeShot];
    if (!s || !projectId) return;
    await run(() => apiRequest(`/projects/${projectId}/shots/${s.id}/candidate`, {
      method: 'POST', body: JSON.stringify({ source: 'BROLL', assetId }),
    }), '选择素材');
  }

  async function chooseBrollAssetFor(shotId: string, assetId: string) {
    if (!projectId) return;
    await run(() => apiRequest(`/projects/${projectId}/shots/${shotId}/candidate`, {
      method: 'POST', body: JSON.stringify({ source: 'BROLL', assetId }),
    }), '选择素材');
  }

  /**
   * 让 Agent 为指定镜头生成画面：读该镜文案 → 选 skill + 填参数 → 小黑屋渲染 → 进成片。
   * 🔴 targetShotId 必须显式传入：按钮里同时 setActiveShot(i)，React 状态异步更新，
   * 若依赖闭包里的 shot（旧值/undefined）会直接 return，表现为「点了没反应」。
   */
  async function generateAgentVisual(useOverride: boolean, quality: 'draft' | 'final', targetShotId?: string) {
    const shotId = targetShotId ?? shot?.id;
    if (!shotId || !projectId) return;
    // 同一镜头重复点击：取消上一次渲染请求，避免旧结果回来覆盖新结果。
    visualAbortRef.current[shotId]?.abort();
    const controller = new AbortController();
    visualAbortRef.current[shotId] = controller;
    setLoading(true);
    setError('');
    try {
      const res = await withHeavyLimit(() => apiRequest<AgentVisualResult>('/skills/shot-visual', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          projectId,
          shotId,
          quality,
          ...(useOverride && agentInputs ? { inputsOverride: agentInputs } : {}),
        }),
      }));
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setError(`Agent 画面生成失败：${res.error ?? '未知错误'}`);
        return;
      }
      setAgentVisual(res);
      // 存到对应镜头，预览区据此渲染真实 MP4；同时清掉旧的试听态避免混淆
      setVisualByShot((prev) => ({ ...prev, [shotId]: res }));
      if (res.plan?.inputs) setAgentInputs(res.plan.inputs);
      // 本地更新候选，不再整页 refresh：几十个镜头不必因为一镜出图全部重渲染
      setDetail((prev) => prev ? {
        ...prev,
        shots: prev.shots.map((x) => x.id === shotId ? {
          ...x,
          candidates: [
            {
              id: res.candidateId ?? `local-${shotId}`,
              source: 'SKILL',
              assetId: res.assetId ?? null,
              status: 'READY',
              inPointMs: null,
              outPointMs: null,
              playbackRate: null,
              prompt: res.plan
                ? { skillCode: res.plan.skillCode, reason: res.plan.reason, inputs: res.plan.inputs, confidence: res.plan.confidence }
                : null,
              asset: null,
            },
            ...x.candidates.map((c) => ({ ...c, status: c.status === 'READY' ? 'REPLACED' : c.status })),
          ],
        } : x),
      } : prev);
      setNotice(`✓ 第 ${detail?.shots.findIndex((x) => x.id === shotId)! + 1 || ''} 镜画面已生成，右侧预览可播放真实效果`);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || controller.signal.aborted) return;
      setError(`Agent 画面生成失败：${(e as Error).message}`);
    } finally {
      if (visualAbortRef.current[shotId] === controller) delete visualAbortRef.current[shotId];
      setLoading(false);
    }
  }

  const current = detail ? stepIndex[detail.stage] : 0;
  const shot = detail?.shots?.[activeShot];
  const activeCandidate = shot?.candidates?.find((c) => c.status === 'READY');

  return (
    <main className="page">
      <div className="wrap">
        <div className="notice">
          制作流程：导入文章 → 生成口播稿（可编辑）→ 生成配音 → 生成分镜（逐镜可改）→ 预检 → 合成导出。
          每步基于上一步真实结果，关键说法标注原文依据。
        </div>

        {!projectId && (
          <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
            <a className="btn ghost" href="/dashboard/projects">查看已有项目 →</a>
          </div>
        )}

        <div className="steps">
          {['文章与口播', '配音与音色', '分镜与画面', '合成与导出'].map((label, i) => (
            <div key={label} style={{ display: 'contents' }}>
              <div
                className={`step ${activeStep === i ? 'active' : ''} ${current > i ? 'done' : ''} ${current >= i ? 'clickable' : ''}`}
                role={current >= i ? 'button' : undefined}
                tabIndex={current >= i ? 0 : -1}
                title={current >= i ? `前往${label}` : undefined}
                onClick={() => { if (current >= i) setActiveStep(i); }}
                onKeyDown={(e) => { if (current >= i && (e.key === 'Enter' || e.key === ' ')) setActiveStep(i); }}
              >
                <span className="num">{current > i ? '✓' : i + 1}</span>
                <span>{label}</span>
              </div>
              {i < 3 && <div className="step-line" />}
            </div>
          ))}
        </div>

        {error && <div className="notice" style={{ background: '#fdecec', color: '#a12d2d', borderColor: '#f5c2c2' }}>{error}</div>}
        {notice && !error && <div className="notice" style={{ background: '#e9f7ee', color: '#1d6b3a', borderColor: '#bfe3cc' }}>{notice}</div>}

        {!projectId ? (
          <section className="panel">
            <h3>第一步 · 导入公众号文章</h3>
            <div className="import-tabs" role="tablist" aria-label="导入方式">
              <button
                type="button" role="tab" aria-selected={inputMode === 'url'}
                className={inputMode === 'url' ? 'active' : ''}
                onClick={() => setInputMode('url')}
              >① 输入文章链接</button>
              <button
                type="button" role="tab" aria-selected={inputMode === 'paste'}
                className={inputMode === 'paste' ? 'active' : ''}
                onClick={() => setInputMode('paste')}
              >② 直接粘贴标题和正文</button>
            </div>

            {inputMode === 'url' ? (
              <>
                <div className="field">
                  <label>公众号文章链接</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input className="input" value={input.sourceUrl} onChange={(e) => setInput({ ...input, sourceUrl: e.target.value })} placeholder="粘贴公众号文章 URL，例如 https://mp.weixin.qq.com/s/..." />
                    <button
                      className="btn"
                      type="button"
                      disabled={fetching || loading || !input.sourceUrl.trim()}
                      onClick={() => void fetchPreview()}
                      style={{ whiteSpace: 'nowrap' }}
                    >
                      {fetching ? '抓取中…' : '抓取内容'}
                    </button>
                  </div>
                  <div className="hint">先点「抓取内容」预览标题和正文，可修改后再导入；不抓取直接导入则使用服务端抓取结果。</div>
                </div>
                <div className="field">
                  <label>{preview ? '标题（已抓取，可编辑）' : '标题（选填，留空用文章原标题）'}</label>
                  <input className="input" value={input.title} onChange={(e) => setInput({ ...input, title: e.target.value })} placeholder="给视频起个名字" />
                </div>
                {preview && (
                  <div className="field">
                    <label>正文（可编辑，导入时使用你修改后的内容）</label>
                    <textarea
                      className="input"
                      value={input.content}
                      onChange={(e) => setInput({ ...input, content: e.target.value })}
                      style={{ minHeight: 260, resize: 'vertical', lineHeight: 1.7 }}
                    />
                    <div className="hint">
                      已抓取 {preview.charCount} 字 · 检出 {preview.images.length} 张图片、{preview.videos.length} 个视频
                      {preview.inlineImages ? `（跳过 ${preview.inlineImages} 张内联图）` : ''}
                      ，导入后自动存入素材库。
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="field">
                  <label>标题（选填，留空从正文标题提取）</label>
                  <input className="input" value={input.title} onChange={(e) => setInput({ ...input, title: e.target.value })} placeholder="给视频起个名字" />
                </div>
                <div className="field">
                  <label>正文（可直接粘贴图片和格式）</label>
                  <div
                    ref={richRef}
                    className="rich-editor"
                    contentEditable
                    suppressContentEditableWarning
                    data-placeholder="从公众号/网页复制正文（含图片）后直接粘贴到这里……"
                    onPaste={(e) => {
                      const html = e.clipboardData.getData('text/html');
                      if (html) {
                        e.preventDefault();
                        document.execCommand('insertHTML', false, sanitizePastedHtml(html));
                      }
                      window.setTimeout(() => {
                        const el = richRef.current;
                        if (el) setInput((prev) => ({ ...prev, html: el.innerHTML, content: el.innerText }));
                      }, 0);
                    }}
                    onInput={() => {
                      const el = richRef.current;
                      if (el) setInput((prev) => ({ ...prev, html: el.innerHTML, content: el.innerText }));
                    }}
                  />
                  <div className="hint">
                    {input.content.replace(/\s/g, '').length} 字 · 保留加粗/标题/列表/图片/视频；文章里的图片和能取到直链的视频会自动存入素材库（建议 800–4000 字）。
                  </div>
                </div>
              </>
            )}

            <div className="row">
              <div className="field">
                <label>画幅</label>
                <select className="select" value={input.aspectRatio} onChange={(e) => setInput({ ...input, aspectRatio: e.target.value })}>
                  <option value="RATIO_9_16">竖屏 9:16（视频号/抖音）</option>
                  <option value="RATIO_16_9">横屏 16:9（B站/公众号）</option>
                </select>
              </div>
              <div className="field">
                <label>口播稿模式</label>
                <select className="select" value={input.scriptMode} onChange={(e) => setInput({ ...input, scriptMode: e.target.value })}>
                  <option value="AI_ADAPTED">AI 改编为口播稿</option>
                  <option value="ORIGINAL">原文逐字朗读</option>
                </select>
              </div>
            </div>
            <div className="import-note">
              自动抓取的图片/视频会标记为「待确认使用权」存入素材库，合成前请到素材库核对授权；抓不到的视频会在结果里提示。
            </div>
            <button
              className="btn primary"
              onClick={createProject}
              disabled={loading || (inputMode === 'url' ? !input.sourceUrl.trim() : !input.content.trim())}
            >
              {loading ? '导入中…' : '导入并开始解析'}
            </button>
          </section>
        ) : (
          <>
            <div className="section" style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <h2 style={{ fontSize: 20, margin: 0 }}>{detail?.title ?? '制作中'}</h2>
                  <p className="sub" style={{ margin: '4px 0 0' }}>
                    当前阶段：{detail ? stageLabel[detail.stage] : '加载中…'}
                    {detail?.articleSource?.sourceType === 'URL' && <span className="badge" style={{ marginLeft: 10 }}>链接导入</span>}
                    {detail?.articleSource?.sourceType === 'PASTED_TEXT' && <span className="badge" style={{ marginLeft: 10 }}>粘贴导入</span>}
                    {detail?.articleSource?.metadata?.hasFormatting && <span className="badge" style={{ marginLeft: 6 }}>含原文格式</span>}
                    {detail && ['IMPORTING', 'RENDERING'].includes(detail.stage) && (
                      <span className="auto-refresh" style={{ marginLeft: 12 }}><i className="spin" />自动刷新中</span>
                    )}
                  </p>
                </div>
                <a className="btn ghost" href="/dashboard/projects">返回项目列表</a>
              </div>
              {detail && <div className="progress-bar"><i style={{ width: `${progress?.progress ?? Math.min(100, (current / 3) * 100)}%` }} /></div>}
              {detail && <TaskProgress
                detail={detail}
                tick={tick}
                progress={progress}
                onRetry={(type) => void retryTask(type)}
                onScriptMissing={detail.scripts.length === 0 ? () => void run(() => apiRequest(`/projects/${projectId}/script:generate`, { method: 'POST', body: JSON.stringify({}) }), '生成口播稿') : undefined}
              />}
              {detail && paragraphs.length === 0
                && !detail.tasks.some((t) => t.status === 'QUEUED' || t.status === 'RUNNING' || t.status === 'FAILED')
                && !['IMPORTING', 'CONTENT_PENDING', 'STORYBOARD_PENDING', 'RENDERING'].includes(detail.stage) && (
                <div className="notice" style={{ background: '#fff8e6', color: '#8a6100', borderColor: '#f0dfa8' }}>
                  口播稿还没生成。点击下方按钮生成后即可继续。
                  <button className="btn tiny" style={{ marginLeft: 10 }} onClick={() => void run(() => apiRequest(`/projects/${projectId}/script:generate`, { method: 'POST', body: JSON.stringify({}) }), '生成口播稿')}>生成口播稿</button>
                </div>
              )}
              {importMedia && (
                <div className="media-summary">
                  <div className="ms-item"><span className="ms-num">{importMedia.images.length}</span><span className="ms-label">图片入库</span></div>
                  <div className="ms-item"><span className="ms-num">{importMedia.videos.length}</span><span className="ms-label">视频入库</span></div>
                  <div className="ms-item"><span className="ms-num">{importMedia.warnings.length}</span><span className="ms-label">抓取警告</span></div>
                  <div className="ms-note">
                    <div>媒体已自动存入素材库，默认标记「待确认使用权」，合成前请核对授权。</div>
                    {importMedia.warnings.length > 0 && (
                      <details>
                        <summary>查看 {importMedia.warnings.length} 条失败/跳过原因</summary>
                        <ul>{importMedia.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                      </details>
                    )}
                    <a href="/dashboard/assets">前往素材库确认 →</a>
                  </div>
                </div>
              )}
            </div>

            <div className="workbench">
              <div>
                {/* 口播稿（可编辑）—— 第 1 步独立页面 */}
                {detail && activeStep === 0 && paragraphs.length > 0 && (
                  <section className="panel" style={{ marginBottom: 20 }}>
                    <div className="section-kicker">第 1 步 · 文案与口播</div>
                    <h3 className="section-title">文章与口播</h3>
                    <p className="section-desc">先确认口播稿，逐段可改；模型新增与原文可追溯的说法已标注，核对无误后进入配音。</p>
                    <div className="paragraph-edit">
                      {paragraphs.map((p, i) => (
                        <div className="para" key={i}>
                          <div className="kind">
                            {{ opening: '开场', body: '正文', turn: '转折', ending: '结尾' }[p.kind] ?? p.kind}
                            {p.markedAsModelAdded && <div className="mark-added">模型新增·待核实</div>}
                            {p.sourceReference && <div className="mark-source">原文可追溯</div>}
                            <div className="para-tools">
                              <button className="link-btn" type="button" onClick={() => splitParagraph(i)} title="把光标所在位置拆成两段">✂ 拆分</button>
                              <button className="link-btn danger" type="button" disabled={paragraphs.length <= 1} onClick={() => deleteParagraph(i)} title="删除这一段">✕ 删除</button>
                            </div>
                          </div>
                          <textarea
                            ref={(el) => { paraRefs.current[i] = el; }}
                            value={p.text}
                            onChange={(e) => {
                              const next = [...paragraphs];
                              next[i] = { ...p, text: e.target.value };
                              setParagraphs(next);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="card-footer">
                      <button className="btn" disabled={loading} onClick={() => run(
                        () => apiRequest(`/projects/${projectId}/script`, { method: 'POST', body: JSON.stringify({ paragraphs }) }),
                        '保存口播稿',
                        '✓ 口播稿修改已保存',
                        {
                          sync: false,
                          after: () => setDetail((prev) => prev ? {
                            ...prev,
                            stage: 'AUDIO_PENDING',
                            scripts: prev.scripts.length
                              ? [{ ...prev.scripts[0], version: prev.scripts[0].version + 1, content: { paragraphs } }, ...prev.scripts.slice(1)]
                              : prev.scripts,
                          } : prev),
                        },
                      )}>{loading ? '保存中…' : '保存修改'}</button>
                      <span className="save-hint">核对无误后进入下一步</span>
                      <button className="btn primary" onClick={() => setActiveStep(1)}>确认口播稿，进入配音 →</button>
                    </div>
                  </section>
                )}

                {/* 配音与音色 —— 第 2 步独立页面 */}
                {detail && activeStep === 1 && paragraphs.length > 0 && (
                  <section className="panel dubbing-panel" style={{ marginBottom: 20 }}>
                    <div className="section-kicker">第 2 步 · 音频生成</div>
                    <h3 className="section-title">配音与音色</h3>
                    <p className="section-desc">先试听声音，再生成完整口播。此处会调用已配置的 TTS 模型并消耗相应积分。</p>
                    <div className="dubbing-grid">
                      <div className="dubbing-form">
                        <div className="field">
                          <label>TTS 模型</label>
                          <div className="select-static">阿里百炼 · CosyVoice（云端合成）</div>
                        </div>
                        <div className="field">
                          <label>音色</label>
                          <select className="select" value={voice} onChange={(e) => setVoice(e.target.value)}>
                            {VOICE_GROUPS.map((g) => (
                              <optgroup key={g.name} label={g.name}>
                                {g.voices.map((v) => <option key={v.code} value={v.code}>{v.label}</option>)}
                              </optgroup>
                            ))}
                          </select>
                        </div>
                        <div className="field">
                          <label>语速 <span className="rate-value">{rate.toFixed(2)}x</span></label>
                          <input className="rate-slider" type="range" min="0.8" max="1.5" step="0.05" value={rate} onChange={(e) => setRate(Number(e.target.value))} />
                          <div className="hint">当前 TTS 服务按默认语速合成，语速设置即将开放。</div>
                        </div>
                        <div className="tip-box">
                          <span className="tip-icon">✦</span>
                          <span>TTS 服务由管理员配置；未配置时任务会明确提示失败原因，不扣积分。</span>
                        </div>
                        <label className="check-line"><input type="checkbox" defaultChecked /> 配音完成后自动生成字幕时间轴</label>
                      </div>
                      <div className="dubbing-action">
                        {/* 已生成的完整配音：真正可播放的成果，替代过去的静态波形 */}
                        {audioUrl && detail.audios[0] ? (
                          <div className="generated-audio-box">
                            <div className="ga-title">✓ 完整配音已生成 <span>{fmtTime(detail.audios[0].durationMs)}</span></div>
                            <audio src={audioUrl} controls preload="metadata" style={{ width: '100%' }} />
                            <div className="ga-hint">第 {audioVersion || detail.audios[0].version} 版配音 · 换音色重新生成后这里会自动更新</div>
                          </div>
                        ) : (
                          <div className="wave-box">
                            <div className="wave-bars">
                              {Array.from({ length: 44 }).map((_, i) => (
                                <i key={i} style={{ height: `${18 + ((i * 37) % 60)}%` }} />
                              ))}
                            </div>
                            <div className="wave-placeholder">完整配音生成后会在这里显示播放器</div>
                          </div>
                        )}
                        <div className="audition-row">
                          <button className="play-btn" disabled={previewing} onClick={() => previewVoice(voice)}>▶</button>
                          <div className="audition-info">
                            <div className="audition-label">试听音色 · {VOICES.find((v) => v.code === voice)?.label ?? '默认'}</div>
                            <audio src={previewAudio ?? undefined} controls style={{ width: '100%', height: 30 }} />
                            {!previewAudio && <div className="audition-hint">点播放试听 · 约 6 秒</div>}
                          </div>
                        </div>
                        {(() => {
                          const ttsRunning = detail.tasks.some(
                            (t) => t.type === 'TTS_FULL' && (t.status === 'QUEUED' || t.status === 'RUNNING'),
                          );
                          return (
                            <button
                              className="btn primary big-generate"
                              disabled={loading || ttsRunning}
                              onClick={() => run(
                                () => apiRequest(`/projects/${projectId}/audio`, { method: 'POST', body: JSON.stringify({ voice }) }),
                                '生成配音',
                                '✓ 配音任务已提交，正在合成，完成后上方会出现播放器',
                              )}
                            >
                              {loading || ttsRunning
                                ? '⏳ 正在合成配音…（完成后自动显示播放器）'
                                : `♫ ${audioUrl ? '重新生成完整配音' : '生成完整配音'} · 约 ${Math.max(1, Math.ceil(paragraphs.reduce((n, p) => n + p.text.length, 0) / 100))} 积分`}
                            </button>
                          );
                        })()}
                        <div className="hint center">生成前展示示例；模型失败或供应商未计费时不扣积分</div>
                      </div>
                    </div>
                    <div className="card-footer">
                      <button className="btn ghost" onClick={() => setActiveStep(0)}>← 上一步</button>
                      <span className="save-hint">{detail.audios.length > 0 ? '✓ 配音已生成' : '生成配音后进入下一步'}</span>
                      <button className="btn primary" disabled={detail.audios.length === 0} onClick={() => setActiveStep(2)}>确认配音，进入分镜 →</button>
                    </div>
                  </section>
                )}

                {/* 分镜与画面 —— 第 3 步独立页面 */}
                {detail && activeStep === 2 && detail.shots.length > 0 && (
                  <section className="panel storyboard-panel" style={{ marginBottom: 20 }}>
                    <div className="sb-head">
                      <div>
                        <div className="section-kicker">第 3 步 · 分镜编排</div>
                        <h3 className="section-title">分镜与画面</h3>
                        <p className="section-desc">按镜头逐条确认画面方案；可修改文案、切换画面方式，全部确认后进入下一步。</p>
                      </div>
                      <button className="btn" disabled={loading} onClick={() => void confirmAll()}>✓ 全部确认</button>
                    </div>
                    {planningSkills && (
                      <div className="task-progress running" style={{ marginBottom: 14 }}>
                        <div className="tp-icon"><i className="spin" /></div>
                        <div className="tp-body">
                          <div className="tp-title">正在按每个镜头的特点自动挑选画面 Skill<span className="tp-dots">...</span></div>
                          <div className="tp-desc">逐镜读完文案后匹配最合适的呈现方式，约需 30 秒。期间可先浏览文案，选好后会自动填入。</div>
                        </div>
                      </div>
                    )}

                    <VisualQcPanel qc={qc} />

                    <div className="shot-cards">
                      {detail.shots.map((s, i) => {
                        const c = s.candidates?.find((x) => x.status === 'READY');
                        const src = c?.source ?? 'SKILL';
                        const d = drafts[s.id];
                        const draft = d ?? { scriptText: s.scriptText, subject: s.spec?.subject ?? '', action: s.spec?.action ?? '', onScreenText: s.spec?.onScreenText ?? '' };
                        const isActive = i === activeShot;
                        // 兜底只用本镜自己的规划，绝不用全局 agentVisual，否则改一镜全盘联动
                        const skillCode = (skillByShot[s.id] ?? c?.prompt?.skillCode ?? 'narrative.explainer');
                        return (
                          <div className={`shot-card ${s.confirmed ? 'confirmed' : ''}`} key={s.id}>
                            <div className="sc-top">
                              <div className="sc-index">{String(s.ordinal).padStart(2, '0')}</div>
                              <div className="sc-title">
                                <strong>{draft.subject || '镜头标题'}</strong>
                                <span className={`confirm-tag ${s.confirmed ? 'ok' : ''}`}>{s.confirmed ? '✓ 已确认' : '○ 待确认'}</span>
                                <span className="sc-dur">{fmtTime(s.endMs - s.startMs)}</span>
                              </div>
                            </div>
                            <div className="sc-script">{draft.scriptText}</div>
                            {s.spec?.recommendationReason && (
                              <div className="sc-why">
                                <span>✦ {s.spec.recommendationReason}</span>
                                <button className="link-btn" onClick={() => setActiveShot(isActive ? -1 : i)}>{isActive ? '收起编辑' : '编辑描述'}</button>
                              </div>
                            )}

                            {isActive && (
                              <div className="sc-edit">
                                <div className="field"><label>口播字幕</label><textarea className="textarea" style={{ minHeight: 56 }} value={draft.scriptText} onChange={(e) => setDrafts({ ...drafts, [s.id]: { ...draft, scriptText: e.target.value } })} /></div>
                                <div className="row two">
                                  <div className="field"><label>画面主体</label><input className="input" value={draft.subject} onChange={(e) => setDrafts({ ...drafts, [s.id]: { ...draft, subject: e.target.value } })} /></div>
                                  <div className="field"><label>动作变化</label><input className="input" value={draft.action} onChange={(e) => setDrafts({ ...drafts, [s.id]: { ...draft, action: e.target.value } })} /></div>
                                </div>
                                <button className="btn" disabled={loading} onClick={() => saveShot(s.id)}>保存本镜</button>
                              </div>
                            )}

                            {isActive && (
                              <div className="visual-script">
                                <div className="vs-title">画面脚本 · 渲染前确认</div>
                                <div className="vs-grid">
                                  <span>主体</span><b>{s.spec?.visualSpec?.subject || draft.subject || '—'}</b>
                                  <span>动作</span><b>{s.spec?.visualSpec?.action || draft.action || '—'}</b>
                                  <span>台词数据</span><b>{s.spec?.visualSpec?.data || '无'}</b>
                                  <span>语义图标</span><b>{s.spec?.visualSpec?.icon || '未匹配'}</b>
                                </div>
                                <div className="vs-anchor">
                                  <label>锚点：念到这个词时画面元素出场</label>
                                  <div className="row" style={{ gap: 8 }}>
                                    <input
                                      className="input"
                                      value={anchorDraft[s.id] ?? s.spec?.visualSpec?.anchor ?? ''}
                                      placeholder="填口播原文里连续出现的词"
                                      onChange={(e) => setAnchorDraft((prev) => ({ ...prev, [s.id]: e.target.value }))}
                                    />
                                    <button className="btn tiny" disabled={loading} onClick={() => void saveVisualAnchor(s.id)}>保存锚点</button>
                                  </div>
                                  <span className={s.spec?.anchorOk ? 'vs-ok' : 'vs-bad'}>
                                    {s.spec?.anchorOk ? '✓ 锚点已在这句口播中命中' : '⚠ 锚点未命中，画面可能和声音对不上'}
                                  </span>
                                </div>
                                {s.spec?.skillReason && <div className="vs-reason">选此 Skill 的理由：{s.spec.skillReason}</div>}
                              </div>
                            )}

                            <div className="sc-main">
                              <div className="sc-controls">
                                <div className="sc-row-label">画面方式</div>
                                <div className="source-buttons">
                                  <button className={`src-btn ${src === 'SKILL' ? 'on' : ''}`} disabled={loading} onClick={() => { setActiveShot(i); if (src !== 'SKILL') void chooseSource('SKILL'); }}>✦ SKILL</button>
                                  <button className={`src-btn ${src === 'BROLL' ? 'on' : ''}`} disabled={loading} onClick={() => { setActiveShot(i); if (src !== 'BROLL') setBrollShotId(s.id); else setBrollShotId(s.id); }}>▣ B-roll</button>
                                  <button className={`src-btn ${src === 'VIDEO_MODEL' ? 'on' : ''}`} disabled={loading} onClick={() => { setActiveShot(i); if (src !== 'VIDEO_MODEL') void chooseSource('VIDEO_MODEL'); }}>▤ 视频模型</button>
                                </div>

                                {src === 'SKILL' && (
                                  <>
                                    <div className="sc-row-label">推荐 Skill</div>
                                    <div className="skill-select-row">
                                      <select
                                        className="select"
                                        value={skillByShot[s.id] ?? skillCode}
                                        onChange={(e) => {
                                          // 只改当前镜：绝不调用 setAgentVisual 改全局，否则其它镜头跟着变
                                          const originalSkill = skillByShot[s.id] ?? skillCode;
                                          setSkillByShot((prev) => ({ ...prev, [s.id]: e.target.value }));
                                          // 数据飞轮：系统原计划 vs 用户最终选择，积累后可优化自动规划
                                          if (projectId && originalSkill !== e.target.value) {
                                            void apiRequest('/skills/visual-feedback', {
                                              method: 'POST',
                                              body: JSON.stringify({
                                                projectId, shotId: s.id, field: 'skillCode',
                                                original: originalSkill, updated: e.target.value,
                                              }),
                                            }).catch(() => undefined);
                                          }
                                          setSkillReasonByShot((prev) => ({ ...prev, [s.id]: '手动选择的画面样式' }));
                                          plannedSkillShots.current.add(s.id); // 用户已定，不再自动规划覆盖
                                          void apiRequest(`/projects/${projectId}/shots/${s.id}/skill`, {
                                            method: 'POST',
                                            body: JSON.stringify({ skillCode: e.target.value }),
                                          }).catch(() => undefined);
                                          if (isActive) {
                                            setAgentInputs(null);
                                            setAgentVisual({ ok: true, plan: { skillCode: e.target.value, reason: '手动选择的画面样式', inputs: {}, confidence: 1 } });
                                          }
                                        }}
                                      >
                                        {(skills.length ? skills : Object.entries(SKILL_LABELS).map(([code, name]) => (
                                          { code, name, version: '2.1.0', inputDocs: {} }
                                        ))).map((sk) => (
                                          <option key={sk.code} value={sk.code}>{SKILL_LABELS[sk.code] ?? sk.name ?? sk.code}</option>
                                        ))}
                                      </select>
                                      <button className="btn tiny" disabled={loading} onClick={() => { setActiveShot(i); void generateAgentVisual(true, 'draft', s.id); }}>按此重生成</button>
                                    </div>
                                    <div className="sc-row-label">画面来源</div>
                                    <div className="toolbar">
                                      <button className="btn primary tiny" disabled={loading} onClick={() => { setActiveShot(i); void generateAgentVisual(false, 'draft', s.id); }}>✦ 让 Agent 生成画面</button>
                                      {isActive && agentVisual?.plan && activeCandidate?.asset && <button className="btn tiny" disabled={loading} onClick={() => generateAgentVisual(true, 'final', s.id)}>出高清版</button>}
                                    </div>
                                    {isActive && agentVisual?.plan && (
                                      <div className="sc-reason">{skillReasonByShot[s.id] || agentVisual.plan.reason || 'Agent 已按本镜文案选好画面样式与数据。'}</div>
                                    )}
                                  </>
                                )}
                                {src === 'BROLL' && (
                                  <div className="broll-chosen">
                                    <span>已选素材：{c?.asset?.name ?? c?.assetId ?? '未选'}</span>
                                    <button className="btn tiny" onClick={() => { setActiveShot(i); void loadAssets().then(() => setBrollShotId(s.id)); }}>更换素材</button>
                                  </div>
                                )}
                                {src === 'VIDEO_MODEL' && (
                                  <div className="hint">文生视频接入后可为此镜生成动态画面；当前以信息图/字幕呈现，不影响成片结构。</div>
                                )}
                              </div>
                              <div className="sc-preview">
                                <div className="sc-preview-box">
                                  {visualByShot[s.id]?.previewUrl ? (
                                    // 真实画面：Skill 按本镜文案渲染出的 MP4，直接播放而非复述文字
                                    <LazyShotVideo src={visualByShot[s.id].previewUrl!} />
                                  ) : loading && isActive ? (
                                    <>
                                      <i className="spin" />
                                      <span>Agent 正在用 {SKILL_LABELS[skillCode] ?? skillCode} 渲染画面…</span>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        className="sc-play"
                                        onClick={() => { setActiveShot(i); void generateAgentVisual(false, 'draft', s.id); }}
                                        disabled={loading}
                                      >▶</button>
                                      <span>点播放，用当前 Skill 渲染真实画面</span>
                                    </>
                                  )}
                                </div>
                                <div className="sc-preview-actions">
                                  {visualByShot[s.id]?.previewUrl && (
                                    <button className="link-btn" disabled={loading} onClick={() => { setActiveShot(i); void generateAgentVisual(true, 'draft', s.id); }}>↻ 换一版预览</button>
                                  )}
                                  {src === 'BROLL'
                                    ? <button className="link-btn" onClick={() => { setActiveShot(i); void loadAssets().then(() => setBrollShotId(s.id)); }}>▶ 选择 B-roll 预览</button>
                                    : !visualByShot[s.id]?.previewUrl && <button className="link-btn" disabled={loading} onClick={() => { setActiveShot(i); void generateAgentVisual(false, 'draft', s.id); }}>▶ 进行 Skill 预览</button>}
                                </div>
                              </div>
                            </div>

                            <div className="sc-footer">
                              <button className={`btn ${s.confirmed ? '' : 'primary'}`} disabled={loading} onClick={() => run(
                                () => apiRequest(`/projects/${projectId}/shots/${s.id}/confirm`, { method: 'POST', body: JSON.stringify({}) }),
                                '确认镜头',
                                `✓ 第 ${i + 1} 镜已确认`,
                                {
                                  sync: false,
                                  after: () => setDetail((prev) => prev ? {
                                    ...prev,
                                    shots: prev.shots.map((x) => x.id === s.id ? { ...x, confirmed: true } : x),
                                  } : prev),
                                },
                              )}>
                                {s.confirmed ? '✓ 已确认（点击可刷新）' : '确认此镜头'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                        {/* 预检 + 合成 */}
                        <div className="preflight-box">
                          <div className="toolbar">
                            <button className="btn" disabled={loading} onClick={() => void runPreflight()}>全片预检</button>
                            <span className="sub">合成前会自动预检，以下问题需先处理</span>
                          </div>
                          {preflight && (
                            <div className={preflight.passed ? 'pf-ok' : 'pf-bad'}>
                              <div>{preflight.passed ? '✓ 预检通过' : `✗ 发现 ${preflight.issues.length} 项问题`} · {preflight.shotCount} 镜 · 约 {preflight.durationSec} 秒 · 合成需 {preflight.estimate.renderCredits} 积分（可用 {preflight.estimate.availableCredits}）</div>
                              {!preflight.passed && (
                                <ul className="pf-issues">
                                  {preflight.issues.slice(0, 8).map((it, i) => <li key={i}>{it.shotOrdinal ? `第 ${it.shotOrdinal} 镜：` : ''}{it.reason}</li>)}
                                </ul>
                              )}
                            </div>
                          )}
                          <button className="btn primary" style={{ marginTop: 12 }} disabled={loading} onClick={() => void startRender()}>
                            {loading ? '合成中…' : '确认无误，合成视频'}
                          </button>
                        </div>
                        <div className="card-footer" style={{ marginTop: 16 }}>
                          <button className="btn ghost" onClick={() => setActiveStep(1)}>← 上一步</button>
                          <span className="save-hint">{detail.shots.every((s) => s.confirmed) ? '✓ 全部镜头已确认' : `还有 ${detail.shots.filter((s) => !s.confirmed).length} 镜未确认`}</span>
                          <button className="btn primary" onClick={() => setActiveStep(3)}>进入合成与导出 →</button>
                        </div>
                  </section>
                )}

                {/* 合成与导出 —— 第 4 步独立页面 */}
                {detail && activeStep === 3 && (
                  <section className="panel" style={{ marginBottom: 20 }}>
                    <div className="section-kicker">第 4 步 · 合成与导出</div>
                    <h3 className="section-title">成片与导出</h3>
                    <p className="section-desc">合成完成后可在线预览并下载 MP4，也可导出字幕、口播稿等配套文件。</p>
                    {qc && qc.overall < 80 && (
                      <div className="notice" style={{ background: '#fff8e6', color: '#8a6100', borderColor: '#f0dfa8' }}>
                        画面质检只有 {qc.overall} 分。建议回到「分镜与画面」修正锚点、数字或重复的 Skill 后再合成。
                      </div>
                    )}
                    <VisualQcPanel qc={qc} />
                    {outputUrl ? (
                      <>
                        <video src={outputUrl} controls style={{ width: '100%', maxWidth: 640, borderRadius: 10 }} />
                        <div className="toolbar" style={{ marginTop: 14 }}>
                          <a className="btn primary" href={outputUrl} download>↓ 下载 MP4</a>
                          <button className="btn" onClick={() => void getOutputUrl()}>刷新成片</button>
                        </div>
                        <div className="export-links" style={{ marginTop: 16, display: 'grid', gap: 8, maxWidth: 320 }}>
                          {[
                            { kind: 'srt', label: 'SRT 字幕' },
                            { kind: 'script', label: '口播稿（Markdown）' },
                            { kind: 'storyboard', label: '分镜表（Markdown）' },
                            { kind: 'manifest', label: '项目清单（JSON）' },
                          ].map((x) => (
                            <a key={x.kind} className="btn" href={`/api/v1/projects/${projectId}/exports/${x.kind}`} target="_blank" rel="noreferrer">导出 {x.label}</a>
                          ))}
                        </div>
                      </>
                    ) : (
                      <>
                      <div className="notice" style={{ background: '#fff8e6', color: '#8a6100', borderColor: '#f0dfa8' }}>
                        成片尚未生成。先预检再提交合成，渲染完成后页面会自动出现播放器。{' '}
                        <button className="btn tiny" onClick={() => void runPreflight()}>全片预检</button>
                        {' '}
                        <button className="btn tiny primary" disabled={loading} onClick={() => void startRender()}>
                          {loading ? '提交中…' : '▶ 提交合成'}
                        </button>
                        {' '}
                        <button className="btn tiny" onClick={() => void getOutputUrl()}>检查成片</button>
                      </div>
                      {preflight && (
                        <div className={preflight.passed ? 'pf-ok' : 'pf-bad'} style={{ marginTop: 10 }}>
                          <div>{preflight.passed ? '✓ 预检通过' : `✗ 发现 ${preflight.issues.length} 项问题`} · {preflight.shotCount} 镜 · 约 {preflight.durationSec} 秒 · 合成需 {preflight.estimate.renderCredits} 积分（可用 {preflight.estimate.availableCredits}）</div>
                          {!preflight.passed && (
                            <ul className="pf-issues">
                              {preflight.issues.slice(0, 8).map((it, i) => <li key={i}>{it.shotOrdinal ? `第 ${it.shotOrdinal} 镜：` : ''}{it.reason}</li>)}
                            </ul>
                          )}
                        </div>
                      )}
                      </>
                    )}
                    <div className="card-footer" style={{ marginTop: 16 }}>
                      <button className="btn ghost" onClick={() => setActiveStep(2)}>← 上一步</button>
                    </div>
                  </section>
                )}
              </div>

              {/* 右侧预览 */}
              <div>
                <div className="panel">
                  <h3>画面预览</h3>
                  {shot ? (
                    <div className="preview-phone">
                      <div className="p-index">{shot.ordinal} / {detail?.shots.length}</div>
                      <div className="p-subject">{shotDraft?.subject || shot.spec?.subject || '要点'}</div>
                      <div className="p-action">{shotDraft?.action || shot.spec?.action}</div>
                      <div className="p-subtitle">{shotDraft?.scriptText || shot.scriptText}</div>
                    </div>
                  ) : (
                    <div className="preview-phone">
                      <div className="p-subject">文章转视频</div>
                      <div className="p-action">逐镜预览会显示在这里</div>
                    </div>
                  )}
                  {shot?.sourceReference && <div className="hint" style={{ marginTop: 12 }}>原文依据：{shot.sourceReference}</div>}
                </div>
                {outputUrl && activeStep !== 3 && (
                  <div className="panel" style={{ marginTop: 20 }}>
                    <h3>成片</h3>
                    <video src={outputUrl} controls style={{ width: '100%', borderRadius: 10 }} />
                    <a className="btn primary" style={{ marginTop: 12, width: '100%' }} href={outputUrl} download>下载 MP4</a>
                    <div className="export-links" style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                      {[
                        { kind: 'srt', label: 'SRT 字幕' },
                        { kind: 'script', label: '口播稿（Markdown）' },
                        { kind: 'storyboard', label: '分镜表（Markdown）' },
                        { kind: 'manifest', label: '项目清单（JSON）' },
                      ].map((x) => (
                        <a key={x.kind} className="btn" style={{ width: '100%' }}
                           href={`/api/v1/projects/${projectId}/exports/${x.kind}`}
                           target="_blank" rel="noreferrer">导出 {x.label}</a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {/* 从素材库选择 B-roll（弹窗） */}
        {brollShotId && (
          <div className="modal-mask" onClick={() => setBrollShotId(null)}>
            <div className="modal broll-modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h3>从素材库选择 B-roll</h3>
                <button className="modal-x" onClick={() => setBrollShotId(null)}>✕</button>
              </div>
              <p className="section-desc">选择与当前镜头含义相关的视频或图片素材。素材比镜头时长短时会循环延展，较长时会裁到镜头时长。</p>
              <div className="broll-grid">
                {assets.length === 0 && <div className="broll-empty">素材库暂无可用素材，请先上传并声明使用权。</div>}
                {assets.map((a) => (
                  <button
                    key={a.id}
                    className="broll-tile"
                    onClick={() => { void chooseBrollAssetFor(brollShotId, a.id); setBrollShotId(null); }}
                  >
                    <div className="broll-thumb">{a.mimeType.startsWith('video') ? '▶' : '▣'}</div>
                    <div className="broll-name">{a.name}</div>
                    <div className="broll-meta">{a.licenseDeclared ? '已声明使用权' : '待确认使用权'}</div>
                  </button>
                ))}
              </div>
              <div className="modal-foot">
                <button className="btn ghost" onClick={() => setBrollShotId(null)}>取消</button>
                <a className="btn primary" href="/dashboard/assets" target="_blank" rel="noreferrer">↑ 上传新素材</a>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default function WorkbenchPage() {
  return (
    <DashboardShell bare>
      <Suspense fallback={<main className="page"><div className="wrap"><div className="notice">加载工作台…</div></div></main>}>
        <WorkbenchInner />
      </Suspense>
    </DashboardShell>
  );
}
