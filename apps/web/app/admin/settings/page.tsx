'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import Markdown from '../../_components/Markdown';

type SettingRow = { key: string; category: string; value: unknown; version?: number; updatedAt?: string };
type FaqItem = { question: string; answer: string };
type HomeVideo = { title: string; subtitle: string; description: string; badge: string; objectKey: string };
type BrandInfo = {
  siteName: string;
  domain: string;
  logo: string;
  themeColor: string;
  footer: string;
  seoTitle: string;
  seoDescription: string;
};
type LegalDoc = { title: string; markdown: string; updatedAt: string };
type LegalType = 'terms' | 'privacy';
type SettingsTab = 'brand' | 'faq' | 'videos' | LegalType;

const SETTINGS_TABS: Array<{ key: SettingsTab; label: string }> = [
  { key: 'brand', label: '站点信息' },
  { key: 'faq', label: '常见问题' },
  { key: 'videos', label: '首页视频' },
  { key: 'terms', label: '服务条款' },
  { key: 'privacy', label: '隐私政策' },
];
const EMPTY_LEGALS: Record<LegalType, LegalDoc> = {
  terms: { title: '服务条款', markdown: '', updatedAt: '' },
  privacy: { title: '隐私政策', markdown: '', updatedAt: '' },
};

const EMPTY_BRAND: BrandInfo = {
  siteName: '', domain: '', logo: '', themeColor: '#1f6feb', footer: '', seoTitle: '', seoDescription: '',
};

function brandFrom(value: unknown): BrandInfo {
  const row = (value ?? {}) as Record<string, unknown>;
  const seo = (row.seo ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
  return {
    siteName: str(row.siteName),
    domain: str(row.domain),
    logo: str(row.logo),
    themeColor: str(row.themeColor) || '#1f6feb',
    footer: str(row.footer),
    seoTitle: str(seo.title),
    seoDescription: str(seo.description),
  };
}

function faqsOf(value: unknown): FaqItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      question: String((item as Record<string, unknown>).question ?? ''),
      answer: String((item as Record<string, unknown>).answer ?? ''),
    }));
}

export default function AdminSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [brand, setBrand] = useState<BrandInfo>(EMPTY_BRAND);
  const [brandRaw, setBrandRaw] = useState<Record<string, unknown>>({});
  const [faqs, setFaqs] = useState<FaqItem[]>([]);
  const [homeVideos, setHomeVideos] = useState<HomeVideo[]>([]);
  const [legals, setLegals] = useState<Record<LegalType, LegalDoc>>(EMPTY_LEGALS);
  const [activeTab, setActiveTab] = useState<SettingsTab>('brand');
  const [uploadingVideo, setUploadingVideo] = useState(-1);
  const videoFileRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [saving, setSaving] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const rows = await apiRequest<SettingRow[]>('/admin/site-settings');
      const list = Array.isArray(rows) ? rows : [];
      const brandRow = list.find((row) => row.key === 'site.brand');
      const faqRow = list.find((row) => row.key === 'site.faq');
      setBrandRaw((brandRow?.value ?? {}) as Record<string, unknown>);
      setBrand(brandFrom(brandRow?.value));
      setFaqs(faqsOf(faqRow?.value));
      const videos = await apiRequest<HomeVideo[]>('/admin/home-videos');
      setHomeVideos(Array.isArray(videos) ? videos : []);
      const legal = await apiRequest<Record<LegalType, LegalDoc>>('/public/legal');
      setLegals(legal?.terms && legal?.privacy ? legal : EMPTY_LEGALS);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function save(key: string, value: unknown, label: string) {
    setSaving(label);
    setError('');
    setNotice('');
    try {
      await apiRequest(`/admin/site-settings/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ value, category: 'site' }),
      });
      setNotice(`${label}已保存并生效。`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving('');
    }
  }

  function submitBrand(e: FormEvent) {
    e.preventDefault();
    const seo = (brandRaw.seo ?? {}) as Record<string, unknown>;
    void save('site.brand', {
      ...brandRaw,
      siteName: brand.siteName.trim(),
      domain: brand.domain.trim(),
      logo: brand.logo.trim(),
      themeColor: brand.themeColor,
      footer: brand.footer.trim(),
      seo: { ...seo, title: brand.seoTitle.trim(), description: brand.seoDescription.trim() },
    }, '站点信息');
  }

  function submitFaq(e: FormEvent) {
    e.preventDefault();
    void save('site.faq', faqs, '常见问题');
  }

  function saveLegal(type: LegalType) {
    const updatedAt = new Date().toISOString().slice(0, 10);
    const doc = { ...legals[type], updatedAt };
    setLegals((current) => ({ ...current, [type]: doc }));
    void save(`site.${type}`, { markdown: doc.markdown, updatedAt }, type === 'terms' ? '服务条款' : '隐私政策');
  }

  async function submitHomeVideos(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setSaving('首页视频');
    try {
      await apiRequest('/admin/home-videos', {
        method: 'PUT',
        body: JSON.stringify({ items: homeVideos }),
      });
      setNotice('首页演示视频已保存，官网刷新后即可看到。');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving('');
    }
  }

  async function uploadHomeVideo(index: number, file: File) {
    setUploadingVideo(index);
    setError('');
    setNotice('');
    try {
      const auth = await apiRequest<{ uploadUrl: string; objectKey: string }>('/admin/media/upload-authorization', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'video/mp4',
          sizeBytes: file.size,
          scope: 'home',
        }),
      });
      const put = await fetch(auth.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type || 'video/mp4' },
        body: file,
      });
      if (!put.ok) throw new Error(`上传 OSS 失败（HTTP ${put.status}）`);
      const next = [...homeVideos];
      next[index] = { ...next[index], objectKey: auth.objectKey };
      setHomeVideos(next);
      setNotice('视频已上传，记得点"保存首页视频"使其生效。');
    } catch (err) {
      setError(`上传失败：${(err as Error).message}`);
    } finally {
      setUploadingVideo(-1);
    }
  }

  function legalEditor(type: LegalType) {
    const doc = legals[type];
    const label = type === 'terms' ? '服务条款' : '隐私政策';
    return (
      <section className="section">
        <div className="row-between" style={{ marginBottom: 14 }}>
          <div>
            <h2>{label}</h2>
            <p className="sub">支持 Markdown：# 标题、- 列表、**加粗**、[链接](地址)、行内代码。保存后官网对应页面立即更新。</p>
          </div>
          <span className="badge gray">更新于 {doc.updatedAt || '—'}</span>
        </div>
        <div className="panel legal-editor">
          <div className="legal-editor-pane">
            <div className="legal-pane-title">Markdown 编辑</div>
            <textarea
              className="textarea legal-textarea"
              value={doc.markdown}
              onChange={(e) => setLegals((current) => ({
                ...current,
                [type]: { ...current[type], markdown: e.target.value },
              }))}
            />
          </div>
          <div className="legal-editor-pane">
            <div className="legal-pane-title">实时预览</div>
            <div className="legal-preview"><Markdown content={doc.markdown} /></div>
          </div>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn primary" type="button" disabled={saving === label} onClick={() => saveLegal(type)}>
            {saving === label ? '保存中…' : `保存${label}`}
          </button>
          <a className="btn" href={type === 'terms' ? '/terms' : '/privacy'} target="_blank" rel="noreferrer">查看官网页面</a>
        </div>
      </section>
    );
  }

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>站点设置</h1>
          <p>按页签管理官网品牌信息、常见问题、首页演示视频与服务条款 / 隐私政策。保存后立即生效，并记录审计日志。</p>
        </div>
        <button className="btn" type="button" onClick={() => void load()}>刷新</button>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      {loading && <div className="state-box loading">正在加载站点配置…</div>}

      {!loading && (
        <>
          <div className="admin-tabs" role="tablist">
            {SETTINGS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={activeTab === tab.key ? 'active' : ''}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'brand' && (
          <section className="section">
            <div className="row-between" style={{ marginBottom: 14 }}>
              <div>
                <h2>站点信息</h2>
                <p className="sub">官网名称、域名、页脚与搜索展示信息，修改后前台与 FAQ 页同步生效。</p>
              </div>
            </div>
            <form className="panel form-stack" onSubmit={submitBrand}>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: '1 1 220px' }}>
                  <label>站点名称</label>
                  <input className="input" value={brand.siteName} onChange={(e) => setBrand({ ...brand, siteName: e.target.value })} placeholder="例如 文转视" />
                </div>
                <div className="field" style={{ flex: '1 1 220px' }}>
                  <label>域名</label>
                  <input className="input" value={brand.domain} onChange={(e) => setBrand({ ...brand, domain: e.target.value })} placeholder="例如 makevideo.example.com" />
                </div>
              </div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: '1 1 260px' }}>
                  <label>Logo 地址（可选）</label>
                  <input className="input" value={brand.logo} onChange={(e) => setBrand({ ...brand, logo: e.target.value })} placeholder="留空则使用文字标识" />
                </div>
                <div className="field" style={{ flex: '0 1 160px' }}>
                  <label>主题色</label>
                  <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                    <input type="color" value={brand.themeColor} onChange={(e) => setBrand({ ...brand, themeColor: e.target.value })} style={{ width: 44, height: 38, padding: 2, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)' }} />
                    <input className="input" value={brand.themeColor} onChange={(e) => setBrand({ ...brand, themeColor: e.target.value })} placeholder="#1f6feb" />
                  </div>
                </div>
              </div>
              <div className="field">
                <label>页脚文案</label>
                <input className="input" value={brand.footer} onChange={(e) => setBrand({ ...brand, footer: e.target.value })} />
              </div>
              <div className="field">
                <label>SEO 标题</label>
                <input className="input" value={brand.seoTitle} onChange={(e) => setBrand({ ...brand, seoTitle: e.target.value })} />
              </div>
              <div className="field">
                <label>SEO 描述</label>
                <textarea className="textarea" style={{ minHeight: 80 }} value={brand.seoDescription} onChange={(e) => setBrand({ ...brand, seoDescription: e.target.value })} />
              </div>
              <div className="row">
                <button className="btn primary" type="submit" disabled={saving === '站点信息'}>
                  {saving === '站点信息' ? '保存中…' : '保存站点信息'}
                </button>
              </div>
            </form>
          </section>
          )}

          {activeTab === 'faq' && (
          <section className="section">
            <div className="row-between" style={{ marginBottom: 14 }}>
              <div>
                <h2>常见问题</h2>
                <p className="sub">直接编辑问答、调整顺序；官网 FAQ 页按这个顺序展示。</p>
              </div>
              <span className="badge gray">{faqs.length} 条</span>
            </div>
            <form className="panel form-stack" onSubmit={submitFaq}>
              {faqs.map((item, index) => (
                <div className="faq-edit" key={index}>
                  <div className="row-between" style={{ marginBottom: 8 }}>
                    <strong>第 {index + 1} 条</strong>
                    <div className="row">
                      <button className="mini-btn" type="button" disabled={index === 0} onClick={() => {
                        const next = [...faqs]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setFaqs(next);
                      }}>上移</button>
                      <button className="mini-btn" type="button" disabled={index === faqs.length - 1} onClick={() => {
                        const next = [...faqs]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; setFaqs(next);
                      }}>下移</button>
                      <button className="mini-btn danger" type="button" onClick={() => setFaqs(faqs.filter((_, i) => i !== index))}>删除</button>
                    </div>
                  </div>
                  <div className="field">
                    <label>问题</label>
                    <input className="input" required value={item.question} onChange={(e) => {
                      const next = [...faqs]; next[index].question = e.target.value; setFaqs(next);
                    }} />
                  </div>
                  <div className="field">
                    <label>回答</label>
                    <textarea className="textarea" required style={{ minHeight: 88 }} value={item.answer} onChange={(e) => {
                      const next = [...faqs]; next[index].answer = e.target.value; setFaqs(next);
                    }} />
                  </div>
                </div>
              ))}
              <div className="row">
                <button className="btn" type="button" onClick={() => setFaqs([...faqs, { question: '', answer: '' }])}>新增问答</button>
                <button className="btn primary" type="submit" disabled={saving === '常见问题' || faqs.length === 0}>
                  {saving === '常见问题' ? '保存中…' : '保存常见问题'}
                </button>
              </div>
            </form>
          </section>
          )}

          {activeTab === 'videos' && (
          <section className="section">
            <div className="row-between" style={{ marginBottom: 14 }}>
              <div>
                <h2>首页演示视频</h2>
                <p className="sub">官网首页"看看它能做出什么"区域会按这里的顺序展示视频。</p>
              </div>
              <span className="badge gray">{homeVideos.length} 条</span>
            </div>
            <form className="panel form-stack" onSubmit={submitHomeVideos}>
              {homeVideos.map((video, index) => (
                <div className="faq-edit" key={index}>
                  <div className="row-between" style={{ marginBottom: 8 }}>
                    <strong>第 {index + 1} 条</strong>
                    <div className="row">
                      <button className="mini-btn" type="button" disabled={index === 0} onClick={() => {
                        const next = [...homeVideos]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setHomeVideos(next);
                      }}>上移</button>
                      <button className="mini-btn" type="button" disabled={index === homeVideos.length - 1} onClick={() => {
                        const next = [...homeVideos]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; setHomeVideos(next);
                      }}>下移</button>
                      <button className="mini-btn danger" type="button" onClick={() => setHomeVideos(homeVideos.filter((_, i) => i !== index))}>删除</button>
                    </div>
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    <div className="field" style={{ flex: '1 1 180px' }}>
                      <label>标题</label>
                      <input className="input" required value={video.title} onChange={(e) => {
                        const next = [...homeVideos]; next[index].title = e.target.value; setHomeVideos(next);
                      }} />
                    </div>
                    <div className="field" style={{ flex: '1 1 180px' }}>
                      <label>副标题</label>
                      <input className="input" value={video.subtitle} onChange={(e) => {
                        const next = [...homeVideos]; next[index].subtitle = e.target.value; setHomeVideos(next);
                      }} />
                    </div>
                    <div className="field" style={{ flex: '0 1 130px' }}>
                      <label>角标</label>
                      <input className="input" value={video.badge} onChange={(e) => {
                        const next = [...homeVideos]; next[index].badge = e.target.value; setHomeVideos(next);
                      }} />
                    </div>
                  </div>
                  <div className="field">
                    <label>说明</label>
                    <input className="input" value={video.description} onChange={(e) => {
                      const next = [...homeVideos]; next[index].description = e.target.value; setHomeVideos(next);
                    }} />
                  </div>
                  <div className="field">
                    <label>视频文件</label>
                    <div className="row">
                      <input className="input" style={{ flex: 1 }} value={video.objectKey} onChange={(e) => {
                        const next = [...homeVideos]; next[index].objectKey = e.target.value; setHomeVideos(next);
                      }} placeholder="上传后自动填入，也可手动填写对象键" />
                      <input
                        ref={(el) => { videoFileRefs.current[index] = el; }}
                        type="file" accept="video/mp4,video/webm" hidden
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void uploadHomeVideo(index, file);
                          e.target.value = '';
                        }}
                      />
                      <button className="btn" type="button" disabled={uploadingVideo === index}
                        onClick={() => videoFileRefs.current[index]?.click()}>
                        {uploadingVideo === index ? '上传中…' : '上传视频'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              <div className="row">
                <button className="btn" type="button" onClick={() => setHomeVideos([...homeVideos, { title: '', subtitle: '', description: '', badge: '', objectKey: '' }])}>新增视频</button>
                <button className="btn primary" type="submit" disabled={saving === '首页视频' || homeVideos.length === 0}>
                  {saving === '首页视频' ? '保存中…' : '保存首页视频'}
                </button>
              </div>
            </form>
          </section>
          )}

          {activeTab === 'terms' && legalEditor('terms')}
          {activeTab === 'privacy' && legalEditor('privacy')}
        </>
      )}
    </>
  );
}
