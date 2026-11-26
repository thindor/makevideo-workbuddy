'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../../lib/api';

type OssObject = {
  name: string;
  size: number;
  lastModified: string;
  type: string;
  url: string | null;
  references: string[];
};
type OssResponse = { objects: OssObject[]; nextMarker: string | null; truncated: boolean };

function fmtSize(bytes: number) {
  if (!bytes) return '—';
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}
function fmtDate(value: string) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}
function kindOf(item: OssObject) {
  const name = item.name.toLowerCase();
  if (name.endsWith('.mp4') || name.endsWith('.webm')) return '视频';
  if (name.endsWith('.mp3') || name.endsWith('.wav') || name.endsWith('.m4a')) return '音频';
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(name)) return '图片';
  if (name.endsWith('.zip')) return '压缩包';
  return '其他';
}

export default function AdminOssPage() {
  const [prefixInput, setPrefixInput] = useState('');
  const [prefix, setPrefix] = useState('');
  const [marker, setMarker] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [data, setData] = useState<OssResponse>({ objects: [], nextMarker: null, truncated: false });
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load(nextPrefix = prefix, nextMarker = marker) {
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({ prefix: nextPrefix, marker: nextMarker, maxKeys: '50' });
      const res = await apiRequest<OssResponse>(`/admin/oss/objects?${query.toString()}`);
      setData(res ?? { objects: [], nextMarker: null, truncated: false });
      setNotice('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function applyPrefix(e?: FormEvent) {
    e?.preventDefault();
    setPrefix(prefixInput.trim());
    setHistory([]);
    setMarker('');
    void load(prefixInput.trim(), '');
  }

  function nextPage() {
    if (!data.nextMarker) return;
    setHistory((list) => [...list, marker]);
    setMarker(data.nextMarker!);
    void load(prefix, data.nextMarker!);
  }

  function prevPage() {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((list) => list.slice(0, -1));
    setMarker(previous);
    void load(prefix, previous);
  }

  async function remove(objectKey: string) {
    if (!window.confirm(`确认删除 OSS 文件「${objectKey}」吗？此操作不可恢复。`)) return;
    setDeleting(objectKey);
    setError('');
    setNotice('');
    try {
      await apiRequest('/admin/oss/objects', {
        method: 'DELETE',
        body: JSON.stringify({ objectKey }),
      });
      setNotice(`已删除 ${objectKey}`);
      await load(prefix, marker);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleting('');
    }
  }

  const visible = data.objects.filter((item) => !filter || item.name.toLowerCase().includes(filter.toLowerCase()));
  const totalSize = data.objects.reduce((sum, item) => sum + item.size, 0);

  return (
    <>
      <div className="page-head">
        <h1>OSS 文件</h1>
        <p>按前缀查看对象存储中的文件，支持打开预览和删除。仍被素材库、音频轨或站点配置引用的文件不允许删除。</p>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      <div className="toolbar">
        <form className="search" onSubmit={applyPrefix}>
          <input
            className="input"
            value={prefixInput}
            onChange={(e) => setPrefixInput(e.target.value)}
            placeholder="对象前缀，例如 promo/skill/ 或 projects/"
          />
        </form>
        <button className="btn primary" type="button" onClick={() => applyPrefix()} disabled={loading}>筛选</button>
        <input className="input" style={{ maxWidth: 240 }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="本页文件名过滤" />
        <span className="small muted">本页 {data.objects.length} 个 · {fmtSize(totalSize)}</span>
        <button className="btn" type="button" onClick={() => void load()} disabled={loading}>刷新</button>
      </div>

      {loading && <div className="state-box loading"><i className="spin" /> 正在读取 OSS…</div>}

      {!loading && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>文件名</th><th>类型</th><th>大小</th><th>修改时间</th><th>引用状态</th><th className="nowrap">操作</th></tr>
              </thead>
              <tbody>
                {visible.length === 0 && <tr><td colSpan={6} className="center small muted">当前前缀下没有文件</td></tr>}
                {visible.map((item) => (
                  <tr key={item.name}>
                    <td className="small" style={{ maxWidth: 420, wordBreak: 'break-all' }}>{item.name}</td>
                    <td className="small muted">{kindOf(item)}</td>
                    <td className="small muted nowrap">{fmtSize(item.size)}</td>
                    <td className="xsmall muted nowrap">{fmtDate(item.lastModified)}</td>
                    <td className="xsmall">
                      {item.references.length > 0
                        ? <span className="badge wait" title={item.references.join('、')}>被引用 · {item.references.length}</span>
                        : <span className="badge ok">未引用</span>}
                    </td>
                    <td className="nowrap">
                      <div className="row" style={{ gap: 6 }}>
                        {item.url && <a className="mini-btn" href={item.url} target="_blank" rel="noreferrer">打开</a>}
                        <button
                          className="mini-btn danger"
                          type="button"
                          disabled={item.references.length > 0 || deleting === item.name}
                          onClick={() => void remove(item.name)}
                          title={item.references.length > 0 ? `被引用：${item.references.join('、')}` : '删除对象'}
                        >
                          {deleting === item.name ? '删除中…' : '删除'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="toolbar" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn" type="button" disabled={history.length === 0 || loading} onClick={prevPage}>上一页</button>
            <span className="small muted">前缀：{prefix || '（全部）'}</span>
            <button className="btn" type="button" disabled={!data.truncated || !data.nextMarker || loading} onClick={nextPage}>下一页</button>
          </div>
        </>
      )}
    </>
  );
}
