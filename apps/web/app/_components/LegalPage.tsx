'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import Markdown from './Markdown';

type LegalDoc = { title: string; markdown: string; updatedAt: string };
type LegalDocs = Record<'terms' | 'privacy', LegalDoc>;

/** 服务条款 / 隐私政策共用页面：内容来自后台配置，Markdown 渲染。 */
export default function LegalPage({ type }: { type: 'terms' | 'privacy' }) {
  const [doc, setDoc] = useState<LegalDoc | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<LegalDocs>('/public/legal')
      .then((all) => setDoc(all?.[type] ?? null))
      .catch((e: Error) => setError(e.message));
  }, [type]);

  return (
    <main className="page">
      <div className="wrap" style={{ maxWidth: 900 }}>
        <article className="article" style={{ maxWidth: 'none' }}>
          <span className="tag">法律条款</span>
          <h1 style={{ marginTop: 14 }}>{doc?.title ?? (type === 'terms' ? '服务条款' : '隐私政策')}</h1>
          <div className="meta">更新日期：{doc?.updatedAt ?? '—'}</div>

          <div className="content">
            {!doc && !error && <div className="state-box loading"><i className="spin" /> 正在加载条款内容…</div>}
            {error && <div className="error-box">条款内容加载失败：{error}</div>}
            {doc && <Markdown content={doc.markdown} />}
          </div>
        </article>

        <div className="section" style={{ marginBottom: 64 }}>
          <div className="row">
            <a className="btn" href={type === 'terms' ? '/privacy' : '/terms'}>
              {type === 'terms' ? '查看隐私政策' : '查看服务条款'}
            </a>
            <a className="btn" href="/">返回首页</a>
          </div>
        </div>
      </div>
    </main>
  );
}
