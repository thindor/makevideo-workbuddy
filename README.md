# makevideo-workbuddy

把公众号文章或粘贴的正文，自动做成一条带配音、分镜和动态画面的竖屏视频的 SaaS 平台。

平台同时是用户自己的 Agent 工作台：新建项目即开启一个 Agent，按每个分镜的语义匹配开源 HTML Skill，填参、隔离渲染，再按字级时间戳合成成片。

## 主要功能

- **官网 / 用户后台 / 管理后台**三端完整页面
- 文章链接抓取或富文本粘贴（保留格式，图片/视频自动入素材库）
- 口播稿生成与逐段编辑、拆分、删除
- 配音：DashScope TTS，官方音色白名单，长文分段合成后拼接
- 分镜：按字级时间戳自动对齐，逐镜可改文案、画面方式和 Skill
- Agent 画面：逐镜输出结构化画面契约（主体/动作/数据/锚点/图标），数字接地、锚点接地、相邻 Skill 多样性约束
- 渲染：Skill 独立场景渲染 + 字幕烧录 + 混音导出 MP4
- 画面质检：贴合分 / 多样性分 / 缺陷分；用户修改记录进数据飞轮
- 管理后台：运营概览、用户/项目监控、OSS 管理、套餐与积分、模型权重与亲和性、Skill 演示视频、站点配置、服务条款与隐私政策

## 技术栈

| 层 | 技术 |
| --- | --- |
| Monorepo | pnpm workspace（`@app/api` / `@app/web` / `@app/contracts`） |
| API | NestJS、Prisma、PostgreSQL、Redis + BullMQ |
| Worker | 独立 Node 进程，可配置并发 |
| Web | Next.js 15 App Router、React 19 |
| 模型 | DeepSeek（文本）、DashScope qwen-audio-3.1-tts-flash（配音） |
| 存储 | 阿里云 OSS（预签名 PUT 直传） |
| 渲染 | FFmpeg、Playwright/Chromium、17 个 html-to-video HTML Skill |

## 目录结构

```
apps/api/        NestJS API、Prisma schema、Worker、Skill Runner 与 Agent 规划
apps/web/        Next.js 三端页面
packages/contracts/  前后端共享 zod 契约
skills/html-to-video/ 内置开源 Skill 包（模板与运行脚本）
output/         本地渲染产物（已 gitignore）
.env.example    环境变量模板
```

## 本地启动

前置条件：

- Node.js 22+、pnpm 10+
- Docker（用于 PostgreSQL 16 和 Redis 7），或自行安装这两个服务
- FFmpeg（需在 PATH，或用 `FFMPEG_PATH` 指定）
- 中文字体（默认 `C:/Windows/Fonts/msyh.ttc`，可用 `RENDER_FONT_PATH` 覆盖）

```bash
cp .env.example .env
# 编辑 .env，填入 DeepSeek / DashScope / 阿里云 OSS 的密钥

docker compose up -d          # 启动 PostgreSQL 和 Redis
pnpm install
pnpm prisma:generate
pnpm prisma:migrate
pnpm prisma:seed              # 初始化套餐、积分规则、管理员
pnpm build
```

启动三个进程（分别开三个终端，均在项目根目录执行）：

```bash
# API，http://localhost:3001/api/v1
pnpm --filter @app/api start

# Worker（独立进程，改了渲染逻辑必须重启它）
pnpm --filter @app/api start:worker

# Web，http://localhost:3000
pnpm --filter @app/web start
```

开发模式可用 `pnpm dev:api` / `pnpm dev:web`；Worker 用 `pnpm --filter @app/api dev:worker`。

管理员账号由 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 环境变量控制，请在 `prisma:seed` 前设置；默认值见 `apps/api/prisma/seed.ts`。

## 几个容易踩的点

- **OSS 跨域**：浏览器直传素材和演示视频前，必须给 bucket 配好 `GET / PUT / HEAD` 的 CORS 规则，否则上传会报 `Failed to fetch` 或 `SignatureDoesNotMatch`。
- **Redis 版本**：本地 5.x 可跑，生产建议 6.2+。
- **Worker 并发**：`WORKER_CONCURRENCY` 默认 2。8c16g 机器保守 2、推荐 3、不建议长期超过 4；渲染是 CPU + Chromium 密集型。
- **Skill 渲染**：Skill 在隔离临时目录执行，白名单环境变量、用完即拆；产物根目录由 `SKILL_QUARANTINE_ROOT` 指定。
- **生产构建**：`next build` 前若已有 `.next`，先移走旧目录，避免清理时触发文件保护策略。

## 许可证

内置 Skill 包来源与第三方说明见 `skills/html-to-video/THIRD-PARTY.md`。
