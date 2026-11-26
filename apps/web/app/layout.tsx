import type { Metadata } from 'next';
import './globals.css';
import { SiteHeader } from './_components/SiteHeader';
import { Footer } from './_components/Footer';
import { ThemeSync } from './_components/ThemeSync';

export const metadata: Metadata = {
  title: '文转视 · 公众号文章转视频',
  description: '把公众号文章变成带演示的视频',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <ThemeSync />
        <SiteHeader />
        {children}
        <Footer />
      </body>
    </html>
  );
}
