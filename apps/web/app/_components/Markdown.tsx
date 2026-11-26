'use client';

import { Fragment, type ReactNode } from 'react';

/** 只渲染后台可编辑文本需要的 Markdown 子集，不解释原始 HTML，避免 XSS。 */
function safeHref(href: string): string | null {
  const value = href.trim();
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  return null;
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      out.push(<strong key={match.index}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      out.push(<code key={match.index}>{token.slice(1, -1)}</code>);
    } else {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const href = link ? safeHref(link[2]) : null;
      out.push(href ? <a className="link" href={href} key={match.index}>{link![1]}</a> : token);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export default function Markdown({ content }: { content: string }) {
  const lines = String(content ?? '').split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let paragraph: string[] = [];
  let key = 0;

  function flushList() {
    if (list.length === 0) return;
    const items = list;
    list = [];
    blocks.push(
      <ul key={key++}>{items.map((item, i) => <li key={i}>{inline(item)}</li>)}</ul>,
    );
  }

  function flushParagraph() {
    if (paragraph.length === 0) return;
    const linesInParagraph = paragraph;
    paragraph = [];
    blocks.push(
      <p key={key++}>
        {linesInParagraph.map((line, i) => (
          <Fragment key={i}>{i > 0 && <br />}{inline(line)}</Fragment>
        ))}
      </p>,
    );
  }

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      // 页面已有 h1；Markdown 的一级、二级标题都作为章节 h2 展示。
      const Tag = (level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4') as 'h2' | 'h3' | 'h4';
      blocks.push(<Tag key={key++}>{inline(heading[2])}</Tag>);
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      list.push(bullet[1]);
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();

  return <div className="markdown-body">{blocks}</div>;
}
