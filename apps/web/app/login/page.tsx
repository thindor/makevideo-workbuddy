'use client';

import { useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await apiRequest('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      const next = new URLSearchParams(window.location.search).get('next');
      window.location.href = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
    } catch (err) {
      setError((err as Error).message || '登录失败，请检查邮箱和密码');
    } finally {
      setLoading(false);
    }
  }

  function fillDemo() {
    setEmail('smoke2@test.com');
    setPassword('Test12345');
    setError('');
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <a className="brand" href="/" style={{ display: 'block', marginBottom: 22 }}>文章转<span>视频</span></a>
        <h1>欢迎回来</h1>
        <p className="lead">登录后继续把文章制作成视频。</p>

        {error && <div className="error-box">{error}</div>}

        <div className="demo-tip">
          演示账号：<code>smoke2@test.com</code> / <code>Test12345</code>
          <button type="button" className="link" style={{ border: 0, background: 'none', padding: 0, marginLeft: 8 }} onClick={fillDemo}>一键填入</button>
        </div>

        <form onSubmit={submit}>
          <div className="field">
            <label>邮箱</label>
            <input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </div>
          <div className="field">
            <label>密码</label>
            <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="请输入密码" />
          </div>
          <div className="auth-links">
            <a href="/register">还没有账号？注册</a>
            <a href="/forgot-password">忘记密码？</a>
          </div>
          <button className="btn primary grad-bg" type="submit" disabled={loading || !email || !password}>
            {loading ? '登录中…' : '登录'}
          </button>
        </form>

        <div className="auth-foot">登录即表示你同意 <a href="/terms">服务条款</a> 与 <a href="/privacy">隐私政策</a></div>
      </div>
    </main>
  );
}
