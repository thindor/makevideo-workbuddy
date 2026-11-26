const importFeatures = [
  { icon: '链', title: '公众号链接 / 正文导入', desc: '粘贴文章链接或直接粘贴正文，自动确认正文版本与来源，避免解析到无关内容。' },
  { icon: '版', title: '版本与来源留痕', desc: '每次导入保留原文快照，后续口播稿和分镜都能回溯到对应的原文位置。' },
];

const scriptFeatures = [
  { icon: '原', title: '原文逐字朗读', desc: '忠于原文，适合观点类、引用类内容，不改动你的表述。' },
  { icon: '改', title: 'AI 改编口播稿', desc: '把书面长句改写成适合朗读的口语，分段标注开场、正文、转折与结尾。' },
  { icon: '核', title: '可追溯与标记', desc: 'AI 新增的说法会被标成“模型新增·待核实”，由你确认后再进入配音。' },
];

const voiceFeatures = [
  { icon: '声', title: '多风格音色', desc: '提供多种中文音色，覆盖沉稳解说、轻快叙事等常用风格。' },
  { icon: '听', title: '低价试听', desc: '正式生成前可花少量积分试听一小段，确认语气和节奏再批量合成。' },
];

const shotFeatures = [
  { icon: '技', title: 'Skill 程序化画面', desc: '用可复用的演示 Skill 生成信息图、流程图等画面，适合讲清楚概念与步骤。' },
  { icon: '素', title: '自有 B-roll 素材', desc: '上传你自己的图片和视频，按镜头选用，画面风格完全可控。' },
  { icon: '生', title: '生成式视频', desc: '按镜头描述让模型生成画面，适合氛围镜头与抽象表达。' },
];

const outputFeatures = [
  { icon: '合', title: '整片合成', desc: '配音、字幕、画面按时间轴自动对齐，一键合成完整视频。' },
  { icon: '导', title: '导出 MP4', desc: '输出可直接发布的 MP4，支持竖屏 9:16 与横屏 16:9。' },
];

const flow = [
  { n: '1', title: '导入文章', desc: '链接或正文' },
  { n: '2', title: '口播稿', desc: '原文 / AI 改编' },
  { n: '3', title: '配音', desc: '选音色并试听' },
  { n: '4', title: '分镜', desc: '三种画面方式' },
  { n: '5', title: '合成导出', desc: '成片 MP4' },
];

function FeatureGrid({ items }: { items: { icon: string; title: string; desc: string }[] }) {
  return (
    <div className={`grid ${items.length >= 3 ? 'cols-3' : 'cols-2'}`}>
      {items.map((item) => (
        <div className="card" key={item.title}>
          <div className="icon">{item.icon}</div>
          <h3>{item.title}</h3>
          <p>{item.desc}</p>
        </div>
      ))}
    </div>
  );
}

export default function FeaturesPage() {
  return (
    <main className="page">
      <div className="wrap">
        <section className="hero" style={{ padding: '64px 0 24px' }}>
          <span className="tag">产品功能</span>
          <h1>从一篇文章，到一条<span className="grad">能发布的视频</span></h1>
          <p>把创作者从剪辑里解放出来：系统负责口播、配音、分镜与合成，你只负责确认关键画面和事实。</p>
          <div className="hero-actions">
            <a className="btn primary grad-bg" href="/register">免费开始</a>
            <a className="btn" href="/pricing">查看定价</a>
          </div>
        </section>

        <section className="section">
          <h2>完整制作流程</h2>
          <p className="sub">每一步都基于上一步的真实结果，可回头修改并保留版本。</p>
          <div className="flow">
            {flow.map((step, i) => (
              <div key={step.n} style={{ display: 'contents' }}>
                <div className="flow-node">
                  <div className="n">{step.n}</div>
                  <h4>{step.title}</h4>
                  <p>{step.desc}</p>
                </div>
                {i < flow.length - 1 && <div className="flow-arrow">→</div>}
              </div>
            ))}
          </div>
        </section>

        <section className="section">
          <h2>文章导入</h2>
          <p className="sub">先确认正文版本与来源，再开始生成。</p>
          <FeatureGrid items={importFeatures} />
        </section>

        <section className="section">
          <h2>口播稿：原文朗读或 AI 改编</h2>
          <p className="sub">关键说法标注原文依据，AI 新增内容单独标记待核实。</p>
          <FeatureGrid items={scriptFeatures} />
        </section>

        <section className="section">
          <h2>音色与试听</h2>
          <p className="sub">用少量积分先听一段，确认风格再进行整篇配音。</p>
          <FeatureGrid items={voiceFeatures} />
        </section>

        <section className="section">
          <h2>三种分镜画面方式</h2>
          <p className="sub">每个镜头可单独选择画面来源，逐镜确认后才进入合成。</p>
          <FeatureGrid items={shotFeatures} />
        </section>

        <section className="section">
          <h2>整片合成与导出</h2>
          <p className="sub">时间轴自动对齐，失败阶段保留结果，积分预占与结算有账本可查。</p>
          <FeatureGrid items={outputFeatures} />
        </section>

        <section className="section" style={{ marginBottom: 64 }}>
          <div className="feature-band">
            <h2>准备好了吗？</h2>
            <p>注册即可开始制作，先看效果，再决定是否购买套餐。</p>
            <a className="btn grad-bg" style={{ border: 0 }} href="/register">免费注册</a>
          </div>
        </section>
      </div>
    </main>
  );
}
