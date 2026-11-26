'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import Modal from '../_components/Modal';

type SkillRow = {
  id: string;
  code: string;
  name: string;
  description?: string;
  version: string | number;
  status: string;
  source: 'BUILTIN' | 'DATABASE';
  manifest?: Record<string, unknown>;
  demoObjectKey?: string | null;
  demoUrl?: string | null;
  license?: string;
  inputs?: string[];
  template?: string;
};

type SkillForm = { id?: string; code: string; name: string; manifest: string; demoObjectKey: string; license: string; builtin?: boolean };
const emptyForm: SkillForm = {
  code: '', name: '', manifest: '{\n  "name": "",\n  "description": ""\n}', demoObjectKey: '', license: '',
};

const STATUS_LABELS: Record<string, string> = {
  DRAFT: '草稿', TESTING: '测试中', PUBLISHED: '已发布', RETIRED: '已下线',
};
const STATUS_TONES: Record<string, string> = {
  DRAFT: 'gray', TESTING: 'wait', PUBLISHED: 'ok', RETIRED: 'danger',
};

export default function AdminSkillsPage() {
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'BUILTIN' | 'DATABASE'>('ALL');
  const [editing, setEditing] = useState<SkillForm | null>(null);
  const [form, setForm] = useState<SkillForm>(emptyForm);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; code: string } | null>(null);
  const [previewing, setPreviewing] = useState('');
  const [uploading, setUploading] = useState('');
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  async function load() {
    setLoading(true);
    setError('');
    try {
      const rows = await apiRequest<SkillRow[]>('/admin/skills');
      setSkills(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function openCreate() {
    setForm(emptyForm);
    setError('');
    setEditing(emptyForm);
  }

  function openEdit(row: SkillRow) {
    const builtin = row.source === 'BUILTIN';
    setForm({
      id: builtin ? undefined : String(row.id),
      code: row.code,
      name: row.name,
      manifest: JSON.stringify(row.manifest ?? {}, null, 2),
      demoObjectKey: row.demoObjectKey ?? '',
      license: row.license ?? '',
      builtin,
    });
    setError('');
    setEditing({ id: String(row.id) } as SkillForm);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    let manifest: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(form.manifest);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('manifest 必须是 JSON 对象');
      manifest = parsed as Record<string, unknown>;
    } catch (err) {
      setError(`manifest 解析失败：${(err as Error).message}`);
      return;
    }
    setBusy(true);
    const payload = {
      code: form.code.trim(), name: form.name.trim(), manifest,
      demoObjectKey: form.demoObjectKey.trim(), license: form.license.trim(),
    };
    try {
      if (form.id) await apiRequest(`/admin/skills/${form.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      else await apiRequest('/admin/skills', { method: 'POST', body: JSON.stringify(payload) });
      setEditing(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runPreview(row: SkillRow) {
    setPreviewing(row.code);
    setError('');
    try {
      const res = await apiRequest<{ url: string }>('/admin/skills/preview', {
        method: 'POST', body: JSON.stringify({ code: row.code, durationSec: 5 }),
      });
      setPreview({ url: res.url, code: row.code });
    } catch (err) {
      setError(`预览失败：${(err as Error).message}`);
    } finally {
      setPreviewing('');
    }
  }

  async function uploadDemo(row: SkillRow, file: File) {
    setUploading(row.code);
    setError('');
    setNotice('');
    try {
      const auth = await apiRequest<{ uploadUrl: string; objectKey: string }>('/admin/media/upload-authorization', {
        method: 'POST',
        body: JSON.stringify({ fileName: file.name, mimeType: file.type || 'video/mp4', sizeBytes: file.size, scope: 'skill' }),
      });
      const put = await fetch(auth.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type || 'video/mp4' }, body: file });
      if (!put.ok) throw new Error(`上传 OSS 失败（HTTP ${put.status}）`);
      await apiRequest('/admin/skills/demos', {
        method: 'PUT',
        body: JSON.stringify({ code: row.code, objectKey: auth.objectKey }),
      });
      setNotice(`${row.code} 的演示视频已上传。`);
      await load();
    } catch (err) {
      setError(`上传失败：${(err as Error).message}`);
    } finally {
      setUploading('');
    }
  }

  const visible = skills.filter((row) => {
    if (filter !== 'ALL' && row.source !== filter) return false;
    const q = keyword.trim().toLowerCase();
    return !q || `${row.code} ${row.name} ${row.description ?? ''}`.toLowerCase().includes(q);
  });

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>Skills 库</h1>
          <p>上传 HTML/Canvas Skill ZIP 包，系统会隔离渲染测试并保存不可覆盖的版本。</p>
        </div>
        <button className="btn primary" type="button" onClick={openCreate}>＋ 新建 Skill</button>
      </div>

      <div className="skill-toolbar">
        <div className="tabs-inline">
          {([['ALL', '全部'], ['BUILTIN', '平台内置'], ['DATABASE', '自定义']] as const).map(([value, label]) => (
            <button key={value} type="button" className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
        <input className="input" style={{ maxWidth: 260 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="搜索 Skill 编码或名称" />
        <span className="small muted">{visible.length} 个 Skill</span>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      {loading && <div className="state-box loading">正在加载 Skills…</div>}

      {!loading && (
        <div className="skill-grid">
          {visible.map((row) => (
            <article className="skill-card" key={row.id}>
              <div className="skill-video-wrap">
                {row.demoUrl ? (
                  <video
                    className="skill-card-video"
                    src={row.demoUrl}
                    controls
                    playsInline
                    muted
                    loop
                    autoPlay
                    preload="auto"
                    onLoadedData={(e) => { void e.currentTarget.play().catch(() => undefined); }}
                  />
                ) : (
                  <div className="skill-video-empty">
                    <span className="skill-empty-icon">▶</span>
                    <span>还没有演示视频</span>
                  </div>
                )}
                <input
                  ref={(el) => { fileRefs.current[row.code] = el; }}
                  type="file"
                  accept="video/mp4,video/webm"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void uploadDemo(row, file);
                    e.target.value = '';
                  }}
                />
                <button className="skill-upload-btn" type="button" disabled={uploading === row.code}
                  onClick={() => fileRefs.current[row.code]?.click()}>
                  {uploading === row.code ? '上传中…' : row.demoUrl ? '更换演示' : '上传演示'}
                </button>
              </div>
              <div className="skill-card-body">
                <div className="row-between">
                  <span className={`badge ${STATUS_TONES[row.status] ?? 'gray'}`}>{STATUS_LABELS[row.status] ?? row.status}</span>
                  <span className="xsmall muted">{row.source === 'BUILTIN' ? '平台内置' : '自定义'} · v{String(row.version)}</span>
                </div>
                <h3>{row.name}</h3>
                <code className="skill-code">{row.code}</code>
                <p className="small muted skill-desc">{row.description || '暂无功能说明'}</p>
                <div className="row-actions">
                  <button className="mini-btn primary" type="button" disabled={previewing === row.code} onClick={() => void runPreview(row)}>
                    {previewing === row.code ? '渲染中…' : '实时预览'}
                  </button>
                  <button className="mini-btn" type="button" onClick={() => openEdit(row)}>编辑 Skill</button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {editing && (
        <Modal title={form.id ? '编辑 Skill' : form.builtin ? '基于内置 Skill 创建自定义版本' : '新建 Skill'} onClose={() => setEditing(null)} wide>
          <form onSubmit={submit}>
            {form.builtin && <div className="notice">内置 Skill 的模板由平台维护，这里可把说明与参数另存为自定义版本。</div>}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 220px' }}>
                <label>编码</label>
                <input className="input" required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
              </div>
              <div className="field" style={{ flex: '1 1 220px' }}>
                <label>名称</label>
                <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label>Manifest（JSON 对象）</label>
              <textarea className="textarea" style={{ minHeight: 180 }} required value={form.manifest} onChange={(e) => setForm({ ...form, manifest: e.target.value })} />
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 260px' }}>
                <label>演示素材对象键</label>
                <input className="input" value={form.demoObjectKey} onChange={(e) => setForm({ ...form, demoObjectKey: e.target.value })} />
              </div>
              <div className="field" style={{ flex: '1 1 180px' }}>
                <label>许可证</label>
                <input className="input" value={form.license} onChange={(e) => setForm({ ...form, license: e.target.value })} />
              </div>
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="button" onClick={() => setEditing(null)}>取消</button>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? '提交中…' : form.id ? '保存修改' : '创建'}</button>
            </div>
          </form>
        </Modal>
      )}

      {preview && (
        <Modal title={`Skill 实时预览 · ${preview.code}`} onClose={() => setPreview(null)} wide>
          <video className="skill-preview-video" src={preview.url} controls autoPlay playsInline />
          <div className="hint small muted">这是该 Skill 用示例参数真实渲染出的 MP4。</div>
        </Modal>
      )}
    </>
  );
}
