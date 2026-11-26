'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api';
import { DashboardShell } from '../_components/Shell';

interface Me {
  id: string;
  email: string;
  role: string;
  status?: string;
  displayName?: string | null;
  createdAt?: string;
  lastLoginAt?: string | null;
  workspace?: { id?: string; name?: string } | null;
  workspaceId?: string;
}

interface Preferences {
  aspectRatio: string;
  voice: string;
}

const DEFAULT_PREFS: Preferences = { aspectRatio: 'RATIO_9_16', voice: '' };
const ROLE: Record<string, string> = {
  USER: '普通用户', SUPER_ADMIN: '超级管理员', OPS_ADMIN: '运营管理员', AUDITOR: '审计员',
};
const STATUS: Record<string, string> = { ACTIVE: '正常', DISABLED: '已停用', PENDING: '待激活' };

function fmtDate(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
}

function SettingsContent() {
  const [me, setMe] = useState<Me | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFS);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [localSaved, setLocalSaved] = useState(false);
  const [showDeletion, setShowDeletion] = useState(false);
  const [deletionConfirmed, setDeletionConfirmed] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteResult, setDeleteResult] = useState<{ taskId?: string; scheduledAt?: string } | null>(null);

  useEffect(() => {
    apiRequest<Me>('/auth/profile')
      .then((res) => {
        setMe(res);
        setDisplayName(res.displayName ?? '');
        setState('ok');
        try {
          const raw = window.localStorage.getItem('mv_preferences');
          if (raw) setPrefs({ ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<Preferences>) });
        } catch {
          // 偏好读取失败时使用默认值
        }
      })
      .catch((e: Error) => {
        setError(e.message);
        setState('error');
      });
  }, []);

  async function saveProfile() {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const updated = await apiRequest<{ displayName?: string | null }>('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: displayName.trim() }),
      });
      setDisplayName(updated.displayName ?? '');
      setMe((prev) => (prev ? { ...prev, displayName: updated.displayName ?? null } : prev));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(`保存显示名称失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  function savePrefs() {
    try {
      window.localStorage.setItem('mv_preferences', JSON.stringify(prefs));
      setLocalSaved(true);
      window.setTimeout(() => setLocalSaved(false), 2500);
    } catch {
      setError('浏览器存储不可用，偏好未能保存。');
    }
  }

  async function submitDeletion() {
    if (!deletionConfirmed || deleting) return;
    setDeleting(true);
    setError('');
    try {
      const res = await apiRequest<{ taskId?: string; scheduledAt?: string }>('/auth/delete-request', {
        method: 'POST',
        body: JSON.stringify({ reason: deleteReason.trim() }),
      });
      setDeleteResult(res);
    } catch (e) {
      setError(`注销申请提交失败：${(e as Error).message}`);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>账号设置</h1>
        <p>维护账号资料与本机创作偏好，查看注销流程说明。</p>
      </div>

      {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载账号信息…</div>}
      {state === 'error' && <div className="error-box">账号信息加载失败：{error}。请先登录。</div>}

      {state === 'ok' && me && (
        <>
          {error && <div className="error-box">{error}</div>}

          <section className="section" style={{ marginTop: 0 }}>
            <h2>账户信息</h2>
            <p className="sub">邮箱与角色由管理员在后台维护，如需修改请联系支持。</p>
            <div className="card">
              <div className="table-wrap" style={{ border: 0 }}>
                <table>
                  <tbody>
                    <tr><th style={{ width: 180 }}>邮箱</th><td>{me.email}</td></tr>
                    <tr><th>显示名称</th><td>{me.displayName || <span className="muted">未设置</span>}</td></tr>
                    <tr><th>角色</th><td><span className="badge">{ROLE[me.role] ?? me.role}</span></td></tr>
                    {me.status && <tr><th>账号状态</th><td>{STATUS[me.status] ?? me.status}</td></tr>}
                    <tr><th>用户 ID</th><td className="small muted">{me.id}</td></tr>
                    <tr><th>工作区</th><td>{me.workspace?.name ?? '—'} <span className="small muted">{me.workspace?.id ?? me.workspaceId ?? ''}</span></td></tr>
                    {me.createdAt && <tr><th>注册时间</th><td className="small muted">{fmtDate(me.createdAt)}</td></tr>}
                    {me.lastLoginAt && <tr><th>最近登录</th><td className="small muted">{fmtDate(me.lastLoginAt)}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section className="section">
            <div className="card" style={{ maxWidth: 640 }}>
              <h3>修改显示名称</h3>
              <p className="sub">显示名称会保存到账号，最多 40 字；清空后恢复为未设置。</p>
              <div className="field">
                <label>显示名称</label>
                <input
                  className="input"
                  value={displayName}
                  maxLength={40}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="填写希望展示的名称"
                />
              </div>
              <div className="row-between">
                <span className="small muted">{saved ? '已保存到账号' : '修改后请点击保存'}</span>
                <button className="btn primary" type="button" disabled={saving || displayName.trim().length > 40} onClick={saveProfile}>
                  {saving ? '保存中…' : '保存显示名称'}
                </button>
              </div>
            </div>
          </section>

          <section className="section">
            <h2>创作偏好</h2>
            <p className="sub">这些设置保存在当前浏览器中，不会上传到服务端。</p>
            <div className="card" style={{ maxWidth: 640 }}>
              <div className="row">
                <div className="field">
                  <label>默认画幅</label>
                  <select className="select" value={prefs.aspectRatio} onChange={(e) => setPrefs({ ...prefs, aspectRatio: e.target.value })}>
                    <option value="RATIO_9_16">竖屏 9:16</option>
                    <option value="RATIO_16_9">横屏 16:9</option>
                  </select>
                </div>
                <div className="field">
                  <label>默认音色</label>
                  <input className="input" value={prefs.voice} onChange={(e) => setPrefs({ ...prefs, voice: e.target.value })} placeholder="填写音色代码，可留空" />
                </div>
              </div>
              <div className="row-between">
                <span className="small muted">{localSaved ? '已保存到本机' : '修改后请点击保存'}</span>
                <button className="btn" type="button" onClick={savePrefs}>保存偏好</button>
              </div>
            </div>
          </section>

          <section className="section">
            <h2>账号注销与数据删除</h2>
            <p className="sub">注销将终止订阅并发起工作区数据删除流程，操作不可撤销。</p>
            <div className="card">
              <p className="muted">
                如需注销账号或删除个人数据，请提交申请并通过身份核验。注销后未使用的积分与剩余订阅期限不予折现补偿；
                法律法规要求留存的信息将在法定期限届满后删除。详见
                <a className="link" href="/terms"> 服务条款 </a>与
                <a className="link" href="/privacy"> 隐私政策</a>。
              </p>
              <p className="small muted" style={{ marginTop: 10 }}>
                客服联系方式：[待接入 · 请通过官网公布的客服渠道或工单系统联系我们]。
              </p>
              <div style={{ marginTop: 16 }}>
                <button className="btn" type="button" onClick={() => { setShowDeletion(true); setDeletionConfirmed(false); setDeleteResult(null); setDeleteReason(''); }}>申请注销账号</button>
              </div>
            </div>
          </section>
        </>
      )}

      {showDeletion && (
        <div className="modal-mask" onClick={() => setShowDeletion(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>账号注销申请</h3>
            {deleteResult ? (
              <>
                <div className="notice">
                  申请已提交，任务编号 {deleteResult.taskId ?? '—'}
                  {deleteResult.scheduledAt ? `，计划于 ${fmtDate(deleteResult.scheduledAt)} 完成数据清理` : ''}。
                  后续请通过客服渠道完成身份核验；客服联系方式：[待接入 · 官网公布渠道]。
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn primary" type="button" onClick={() => setShowDeletion(false)}>我知道了</button>
                </div>
              </>
            ) : (
              <>
                <p className="small muted">注销后账号将无法登录，所有项目、素材与积分记录将按流程删除，且不可恢复。请确认这是你的真实意愿。</p>
                <div className="field" style={{ marginTop: 12 }}>
                  <label>注销原因（可选）</label>
                  <textarea className="textarea" style={{ minHeight: 70 }} value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} placeholder="便于我们改进服务，可留空" />
                </div>
                <label className="checkbox-line">
                  <input type="checkbox" checked={deletionConfirmed} onChange={(e) => setDeletionConfirmed(e.target.checked)} />
                  <span>我已了解注销的后果，并确认提交注销申请。</span>
                </label>
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn" type="button" onClick={() => setShowDeletion(false)}>取消</button>
                  <button className="btn primary" type="button" disabled={!deletionConfirmed || deleting} onClick={submitDeletion}>
                    {deleting ? '提交中…' : '确认申请'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export default function SettingsPage() {
  return <DashboardShell><SettingsContent /></DashboardShell>;
}
