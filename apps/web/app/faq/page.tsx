'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';

interface FaqItem {
  question: string;
  answer: string;
}

const FALLBACK: FaqItem[] = [
  { question: '可以直接用公众号链接吗？', answer: '可以粘贴链接，也可以直接粘贴正文。链接解析失败时建议改用正文，避免卡住流程。' },
  { question: 'AI 改编会不会改变我的观点？', answer: '关键句会标注原文依据；无法映射的内容会标成“模型新增”，由你确认后再进入配音。' },
  { question: '视频里的素材有版权吗？', answer: '用户上传素材需要自行确认使用权。平台不把生成结果承诺为已获版权许可。' },
  { question: '积分会过期吗？', answer: '会。订阅套餐发放的积分逐月发放、月末清零，不累计到下月；加购的积分包同样仅在本账期有效。' },
  { question: '生成失败会扣积分吗？', answer: '任务开始时先预占积分，成功后按实际用量结算；平台侧故障导致失败会全额退回预占，流水可在积分与账单中查看。' },
  { question: '支持哪些画幅和导出格式？', answer: '支持竖屏 9:16 与横屏 16:9，成片导出为 MP4，可直接用于视频号、抖音、B站等平台。' },
];

function normalize(raw: unknown): FaqItem[] {
  const root = raw as Record<string, unknown> | null;
  const list = Array.isArray(raw) ? raw : (root?.items ?? root?.data ?? root?.faqs ?? []);
  if (!Array.isArray(list)) return [];
  return (list as Record<string, unknown>[])
    .map((item) => ({
      question: String(item?.question ?? item?.q ?? item?.title ?? '').trim(),
      answer: String(item?.answer ?? item?.a ?? item?.content ?? item?.body ?? '').trim(),
    }))
    .filter((item) => item.question && item.answer);
}

export default function FaqPage() {
  const [items, setItems] = useState<FaqItem[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [usedFallback, setUsedFallback] = useState(false);

  useEffect(() => {
    apiRequest<unknown>('/public/faq')
      .then((res) => {
        const parsed = normalize(res);
        if (parsed.length) {
          setItems(parsed);
        } else {
          setItems(FALLBACK);
          setUsedFallback(true);
        }
        setState('ok');
      })
      .catch(() => {
        setItems(FALLBACK);
        setUsedFallback(true);
        setState('ok');
      });
  }, []);

  return (
    <main className="page">
      <div className="wrap" style={{ maxWidth: 900 }}>
        <section className="hero" style={{ padding: '56px 0 24px' }}>
          <span className="tag">帮助中心</span>
          <h1>常见问题</h1>
          <p>关于文章导入、积分、素材与导出的常见疑问，这里先帮你解答。</p>
        </section>

        {state === 'loading' && <div className="state-box loading"><i className="spin" /> 正在加载问答…</div>}

        {state === 'ok' && (
          <>
            {usedFallback && <div className="notice">内容服务暂时不可用，以下为常见问题示例，具体以实际产品为准。</div>}
            <div className="faq">
              {items.map((item, i) => (
                <details key={`${item.question}-${i}`} open={i === 0}>
                  <summary>{item.question}</summary>
                  <p>{item.answer}</p>
                </details>
              ))}
            </div>
          </>
        )}

        <section className="section">
          <div className="card row-between">
            <div>
              <h3>还没找到答案？</h3>
              <p>可以先注册体验，或在服务条款中了解积分与退款规则。</p>
            </div>
            <div className="row" style={{ flex: '0 0 auto' }}>
              <a className="btn" href="/terms">服务条款</a>
              <a className="btn primary" href="/register">免费注册</a>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
