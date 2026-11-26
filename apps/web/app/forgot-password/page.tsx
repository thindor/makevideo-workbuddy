'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<1 | 2>(1);
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [devToken, setDevToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const validPw = newPassword.length >= 8 && /[A-Za-z]/.test(newPassword) && /[0-9]/.test(newPassword);

  async function requestReset(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiRequest<{ devToken?: string }>('/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (res.devToken) {
        setDevToken(res.devToken);
        setToken(res.devToken);
      }
      setStep(2);
    } catch (err) {
      setError((err as Error).message || '提交失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }

  async function confirmReset(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!validPw) {
      setError('新密码需至少 8 位，并同时包含字母和数字');
      return;
    }
    setLoading(true);
    try {
      await apiRequest('/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token, newPassword }),
      });
      setDone(true);
    } catch (err) {
      setError((err as Error).message || '重置失败，请检查令牌是否正确或已过期');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-shell">
      <div className="auth-card wide">
        <a className="brand" href="/" style={{ display: 'block', marginBottom: 22 }}>文章转<span>视频</span></a>
        <h1>重置密码</h1>
        <p className="lead">{step === 1 ? '第一步：输入注册邮箱，获取重置令牌。' : '第二步：输入令牌与新密码，完成重置。'}</p>

        {error && <div className="error-box">{error}</div>}

        {done ? (
          <>
            <div className="notice">密码已重置成功，请使用新密码登录。</div>
            <a className="btn primary grad-bg" href="/login">前往登录</a>
          </>
        ) : step === 1 ? (
          <form onSubmit={requestReset}>
            <div className="field">
              <label>注册邮箱</label>
              <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            </div>
            <button className="btn primary grad-bg" type="submit" disabled={loading || !email}>
              {loading ? '提交中…' : '获取重置令牌'}
            </button>
          </form>
        ) : (
          <form onSubmit={confirmReset}>
            {devToken && (
              <div className="demo-tip">
                开发模式令牌：<code>{devToken}</code>（已为你自动填入下方输入框；生产环境通过邮件发送）
              </div>
            )}
            <div className="field">
              <label>重置令牌</label>
              <input className="input" required value={token} onChange={(e) => setToken(e.target.value)} placeholder="粘贴重置令牌" />
            </div>
            <div className="field">
              <label>新密码</label>
              <input className="input" type="password" autoComplete="new-password" required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="至少 8 位，含字母和数字" />
              <div className="hint">{newPassword ? (validPw ? '强度合格' : '至少 8 位，且同时包含字母和数字') : '密码强度提示'}</div>
            </div>
            <div className="row">
              <button className="btn" type="button" onClick={() => setStep(1)} disabled={loading}>返回上一步</button>
              <button className="btn primary grad-bg" type="submit" disabled={loading || !token || !newPassword}>
                {loading ? '提交中…' : '确认重置'}
              </button>
            </div>
          </form>
        )}

        <div className="auth-foot">想起来了？<a href="/login">返回登录</a></div>
      </div>
    </main>
  );
}
