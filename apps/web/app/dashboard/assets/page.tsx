'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';

interface Asset {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  createdAt: string;
  mediaMeta?: Record<string, unknown> | null;
  licenseDeclared?: boolean;
}
interface AssetResponse {
  items: Asset[];
  total: number;
  page: number;
  pageSize: number;
}
interface UsageItem {
  candidateId: string;
  shotId: string;
  shotOrdinal: number | null;
  projectId: string | null;
  projectTitle: string | null;
  source: string;
  status: string;
  inPointMs: number | null;
  outPointMs: number | null;
}

const STATUS: Record<string, { label: string; tone: string }> = {
  PROCESSING: { label: '处理中', tone: 'wait' },
  READY: { label: '就绪', tone: 'ok' },
  RESTRICTED: { label: '受限', tone: 'danger' },
  DELETING: { label: '删除中', tone: 'wait' },
  DELETED: { label: '已删除', tone: 'gray' },
  FAILED: { label: '失败', tone: 'danger' },
};

function fmtSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}
function fmtDate(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}

function AssetsContent() {
  const [data, setData] = useState<AssetResponse>({ items: [], total: 0, page: 1, pageSize: 24 });
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [keyword, setKeyword] = useState('');
  const [mimeType, setMimeType] = useState('');
  const [page, setPage] = useState(1);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');
  const [renaming, setRenaming] = useState<Asset | null>(null);
  const [newName, setNewName] = useState('');
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
  const [usageAsset, setUsageAsset] = useState<Asset | null>(null);
  const [usageItems, setUsageItems] = useState<UsageItem[]>([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState('');
  const [busyId, setBusyId] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    setState('loading');
    const query = new URLSearchParams({ page: String(page), pageSize: '24' });
    if (keyword.trim()) query.set('keyword', keyword.trim());
    if (mimeType) query.set('mimeType', mimeType);
    apiRequest<AssetResponse>(`/assets?${query.toString()}`)
      .then((res) => {
        const items = Array.isArray(res?.items) ? res.items : [];
        setData({ items, total: Number(res?.total ?? 0), page: Number(res?.page ?? page), pageSize: Number(res?.pageSize ?? 24) });
        setState('ok');
        items.slice(0, 24).forEach((asset) => {
          if (!asset.mimeType.startsWith('image/') && !asset.mimeType.startsWith('video/')) return;
          apiRequest<{ url?: string }>(`/assets/${asset.id}/url`, { method: 'POST', body: JSON.stringify({}) })
            .then((r) => {
              if (r?.url) setThumbs((prev) => ({ ...prev, [asset.id]: r.url as string }));
            })
            .catch(() => undefined);
        });
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, [page, keyword, mimeType]);

  useEffect(() => { load(); }, [load]);

  async function uploadFile(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setUploading(true);
    const succeeded: string[] = [];
    const failed: string[] = [];
    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        setUploadMsg(`正在上传 ${i + 1}/${files.length}：${file.name}`);
        try {
          const auth = await apiRequest<{ assetId: string; uploadUrl: string; objectKey: string }>('/assets/upload-authorization', {
            method: 'POST',
            body: JSON.stringify({
              fileName: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              licenseDeclared: true,
            }),
          });
          const put = await fetch(auth.uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Type': file.type },
            body: file,
          });
          if (!put.ok) throw new Error(`直传失败（HTTP ${put.status}）`);
          await apiRequest(`/assets/${auth.assetId}/complete`, {
            method: 'POST',
            body: JSON.stringify({}),
          });
          succeeded.push(file.name);
        } catch (err) {
          const message = (err as Error).message;
          failed.push(`${file.name}（${message === 'Failed to fetch' ? '网络或跨域错误，请重试' : message}）`);
        }
      }
      const parts: string[] = [];
      if (succeeded.length) parts.push(`已上传 ${succeeded.length} 个文件`);
      if (failed.length) parts.push(`${failed.length} 个失败：${failed.join('、')}`);
      setUploadMsg(`${parts.join('，')}。`);
      if (succeeded.length) load();
    } finally {
      setUploading(false);
    }
  }

  function openUsage(asset: Asset) {
    setUsageAsset(asset);
    setUsageItems([]);
    setUsageError('');
    setUsageLoading(true);
    apiRequest<UsageItem[]>(`/assets/${asset.id}/usage`)
      .then((res) => setUsageItems(Array.isArray(res) ? res : []))
      .catch((e: Error) => setUsageError(e.message))
      .finally(() => setUsageLoading(false));
  }

  async function saveRename() {
    if (!renaming || !newName.trim()) return;
    setBusyId(renaming.id);
    try {
      await apiRequest(`/assets/${renaming.id}`, { method: 'PATCH', body: JSON.stringify({ name: newName.trim() }) });
      setRenaming(null);
      load();
    } catch (err) {
      setUploadMsg(`重命名失败：${(err as Error).message}`);
    } finally {
      setBusyId('');
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusyId(deleting.id);
    try {
      await apiRequest(`/assets/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      load();
    } catch (err) {
      setUploadMsg(`删除失败：${(err as Error).message}`);
    } finally {
      setBusyId('');
    }
  }

  const totalPages = Math.max(1, Math.ceil(data.total / (data.pageSize || 24)));

  return (
    <>
      <div className="page-head row-between">
        <div>
          <h1>素材库</h1>
          <p>上传自有图片与视频，在分镜中作为 B-roll 使用。</p>
        </div>
        <button
          className="btn primary"
          type="button"
          disabled={uploading}
          title="可同时选择多张图片或多个视频"
          onClick={() => {
            setUploadMsg('');
            fileRef.current?.click();
          }}
        >
          {uploading ? '上传中…' : '上传素材'}
        </button>
      </div>

      <div className="notice">
        上传前请确认你拥有该素材的合法使用权或已获得授权。平台不对生成结果或素材的版权归属作出承诺。
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div className="search">
            <input className="input" value={keyword} onChange={(e) => { setKeyword(e.target.value); setPage(1); }} placeholder="搜索素材名称" />
          </div>
          <select className="select" style={{ maxWidth: 160 }} value={mimeType} onChange={(e) => { setMimeType(e.target.value); setPage(1); }}>
            <option value="">全部类型</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
          </select>
          <span className="small muted">共 {data.total} 个素材</span>
        </div>
        {uploadMsg && <div className={`${uploadMsg.includes('失败') ? 'error-box' : 'notice'}`} style={{ margin: '14px 0 0' }}>{uploadMsg}</div>}
        <input ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime" hidden onChange={uploadFile} />
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载素材…</div>}
      {state === 'error' && <div className="error-box">素材加载失败：{error}。请确认已登录，或稍后重试。</div>}
      {state === 'ok' && data.items.length === 0 && (
        <div className="state-box">
          {keyword || mimeType ? '没有匹配的素材，试试调整筛选条件。' : '还没有素材。点击右上角「上传素材」上传第一份素材吧。'}
        </div>
      )}

      {state === 'ok' && data.items.length > 0 && (
        <>
          <div className="asset-grid">
            {data.items.map((asset) => {
              const url = thumbs[asset.id];
              const isImage = asset.mimeType.startsWith('image/');
              const isVideo = asset.mimeType.startsWith('video/');
              return (
                <div className="asset-card" key={asset.id}>
                  <div
                    className={`asset-thumb ${url && (isImage || isVideo) ? 'clickable' : ''}`}
                    title={url ? '点击查看大图/播放' : undefined}
                    onClick={() => { if (url && (isImage || isVideo)) setPreviewAsset(asset); }}
                  >
                    {url && isImage ? <img src={url} alt={asset.name} /> : null}
                    {url && isVideo ? <video src={url} muted preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} /> : null}
                    {!url && <span>{isImage ? '图片' : isVideo ? '视频' : asset.mimeType}</span>}
                    {url && (isImage || isVideo) && <span className="thumb-preview-hint">点击预览</span>}
                  </div>
                  <div className="info">
                    <div className="name" title={asset.name}>{asset.name || '未命名素材'}</div>
                    <div className="meta">{fmtSize(asset.sizeBytes)} · {fmtDate(asset.createdAt)}</div>
                    <div className="row-between">
                      <span className={`badge ${STATUS[asset.status]?.tone ?? 'gray'}`}>{STATUS[asset.status]?.label ?? asset.status}</span>
                      <div className="row-actions">
                        <button className="mini-btn" type="button" onClick={() => openUsage(asset)}>查看引用</button>
                        <button className="mini-btn" type="button" onClick={() => { setRenaming(asset); setNewName(asset.name); }}>重命名</button>
                        <button className="mini-btn danger" type="button" disabled={busyId === asset.id} onClick={() => setDeleting(asset)}>删除</button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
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

      {previewAsset && (
        <div className="modal-mask" onClick={() => setPreviewAsset(null)}>
          <div className="modal preview-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{previewAsset.name || '未命名素材'}</h3>
              <button className="modal-x" onClick={() => setPreviewAsset(null)}>✕</button>
            </div>
            <div className="preview-stage">
              {previewAsset.mimeType.startsWith('image/') ? (
                <img src={thumbs[previewAsset.id]} alt={previewAsset.name} />
              ) : previewAsset.mimeType.startsWith('video/') ? (
                <video src={thumbs[previewAsset.id]} controls autoPlay playsInline style={{ maxWidth: '100%', maxHeight: '70vh' }} />
              ) : (
                <div className="state-box">该类型素材不支持在线预览</div>
              )}
            </div>
            <div className="small muted" style={{ marginTop: 12 }}>
              {fmtSize(previewAsset.sizeBytes)} · {fmtDate(previewAsset.createdAt)} · {previewAsset.mimeType}
            </div>
            {thumbs[previewAsset.id] && (
              <a className="btn" style={{ marginTop: 12 }} href={thumbs[previewAsset.id]} target="_blank" rel="noreferrer">在新标签页打开</a>
            )}
          </div>
        </div>
      )}

      {renaming && (
        <div className="modal-mask" onClick={() => setRenaming(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>重命名素材</h3>
            <div className="field">
              <label>名称</label>
              <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
            </div>
            <div className="row">
              <button className="btn" type="button" onClick={() => setRenaming(null)}>取消</button>
              <button className="btn primary" type="button" disabled={!newName.trim() || busyId === renaming.id} onClick={saveRename}>保存</button>
            </div>
          </div>
        </div>
      )}

      {deleting && (
        <div className="modal-mask" onClick={() => setDeleting(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>删除素材</h3>
            <p className="small muted">确认删除「{deleting.name || '未命名素材'}」吗？删除后该素材将不再可用于新分镜，已引用它的历史项目不受影响。</p>
            <div className="row">
              <button className="btn" type="button" onClick={() => setDeleting(null)}>取消</button>
              <button className="btn primary" type="button" disabled={busyId === deleting.id} onClick={confirmDelete}>{busyId === deleting.id ? '删除中…' : '确认删除'}</button>
            </div>
          </div>
        </div>
      )}

      {usageAsset && (
        <div className="modal-mask" onClick={() => setUsageAsset(null)}>
          <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <h3>素材引用 · {usageAsset.name || '未命名素材'}</h3>
            <p className="small muted">以下镜头候选引用了该素材，删除前请先替换。</p>
            {usageLoading && <div className="state-box loading" style={{ marginTop: 12 }}><i className="spin" /> 正在加载引用记录…</div>}
            {usageError && <div className="error-box" style={{ marginTop: 12 }}>引用记录加载失败：{usageError}</div>}
            {!usageLoading && !usageError && usageItems.length === 0 && (
              <div className="state-box" style={{ marginTop: 12 }}>该素材尚未被任何镜头引用。</div>
            )}
            {!usageLoading && !usageError && usageItems.length > 0 && (
              <div className="table-wrap table-scroll" style={{ marginTop: 12 }}>
                <table>
                  <thead><tr><th>项目</th><th>镜头</th><th>来源 / 状态</th><th>入出点</th></tr></thead>
                  <tbody>
                    {usageItems.map((item) => (
                      <tr key={item.candidateId}>
                        <td>
                          {item.projectId ? (
                            <a className="link" href={`/dashboard/workbench?id=${item.projectId}`}>{item.projectTitle ?? item.projectId}</a>
                          ) : (item.projectTitle ?? '—')}
                        </td>
                        <td className="nowrap">{item.shotOrdinal ? `第 ${item.shotOrdinal} 镜` : '—'}</td>
                        <td><span className="badge">{item.source ?? '—'}</span> <span className="small muted">{item.status ?? '—'}</span></td>
                        <td className="small muted nowrap">
                          {item.inPointMs !== null && item.outPointMs !== null
                            ? `${(Number(item.inPointMs) / 1000).toFixed(1)}s – ${(Number(item.outPointMs) / 1000).toFixed(1)}s`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn" type="button" onClick={() => setUsageAsset(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function AssetsPage() {
  return <DashboardShell><AssetsContent /></DashboardShell>;
}
