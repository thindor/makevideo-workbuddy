'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';

function passwordScore(pw: string) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (/[A-Za-z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  return score;
}

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const score = passwordScore(password);
  const valid = password.length >= 8 && /[A-Za-z]/.test(password) && /[0-9]/.test(password);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!valid) {
      setError('密码需至少 8 位，并同时包含字母和数字');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setLoading(true);
    try {
      await apiRequest('/auth/register', { method: 'POST', body: JSON.stringify({ email, password }) });
      await apiRequest('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      window.location.href = '/dashboard';
    } catch (err) {
      setError((err as Error).message || '注册失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <a className="brand" href="/" style={{ display: 'block', marginBottom: 22 }}>文章转<span>视频</span></a>
        <h1>创建账号</h1>
        <p className="lead">免费注册，开始把文章变成视频。</p>

        {error && <div className="error-box">{error}</div>}

        <form onSubmit={submit}>
          <div className="field">
            <label>邮箱</label>
            <input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </div>
          <div className="field">
            <label>密码</label>
            <input className="input" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 8 位，含字母和数字" />
            <div className="strength" aria-label="密码强度">
              {[1, 2, 3, 4].map((n) => (
                <i key={n} className={`${n <= score ? 'on' : ''} ${score >= 3 ? 'good' : ''}`} />
              ))}
            </div>
            <div className="hint">
              {password ? (valid ? '强度合格' : '至少 8 位，且同时包含字母和数字') : '密码强度提示'}
            </div>
          </div>
          <div className="field">
            <label>确认密码</label>
            <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="再输入一次密码" />
          </div>
          <button className="btn primary grad-bg" type="submit" disabled={loading || !email || !password || !confirm}>
            {loading ? '注册中…' : '注册并登录'}
          </button>
        </form>

        <div className="auth-foot">已有账号？<a href="/login">直接登录</a></div>
      </div>
    </main>
  );
}
