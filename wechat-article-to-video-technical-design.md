# 公众号文章转视频工具技术方案

版本：v0.1（技术方案，已采纳）  
日期：2026-11-21  
对应产品需求：`wechat-article-to-video-prd.md` v2.3  
状态：推荐技术栈已采纳，进入第一阶段开发；云资源与凭证按环境配置逐步落实

## 1. 目的与范围

本文将 PRD v2.3 转换为可供工程团队估算、拆解和实现的系统方案，描述应用边界、主要模块、数据与异步任务流、服务接口、AI 能力插件、安全、部署、运维和测试要求。本文不改变 PRD 的商业和产品规则。

首发目标是交付一个可运行的商业闭环：官网及 Blog、邮箱账户、订阅与支付、用户项目和素材、文章到视频任务链、管理后台，以及积分账本。当前工作区没有独立的产品原型文件；界面以 PRD 和本方案为准。第一阶段已在仓库中建立 Web/API/Worker 骨架，云资源与数量级按实际部署环境配置。

## 2. 技术决策摘要

| 领域 | 首发建议 | 说明 |
|---|---|---|
| 应用架构 | 模块化单体 + 独立异步 Worker 进程 | API 与 Worker 使用同一代码仓库和领域模块；先不拆微服务，按队列和部署单元隔离重负载任务 |
| Web | Next.js + React + TypeScript | 官网、用户后台和管理后台共用设计系统；服务端仅渲染公开内容，不在浏览器持有服务密钥 |
| API | NestJS + TypeScript，REST + OpenAPI | 提供认证、RBAC、业务事务和 webhook；客户端通过 API 访问所有受保护资源 |
| 数据库 | PostgreSQL | 业务、订单、订阅、积分账本、任务状态和审计的唯一事实来源 |
| 异步队列 | Redis + BullMQ，配合 PostgreSQL Outbox | 承载抓取、AI/TTS/视频调用、素材处理、渲染、清理和周期任务；数据库保存可恢复状态 |
| ORM | Prisma；积分锁定及复杂 SQL 使用显式事务/行锁 | 领域写操作使用事务；不能把 ORM 重试当作幂等保证 |
| 对象存储 | S3 兼容接口；首发部署可用阿里云 OSS | 私有桶、短期签名 URL、分账户前缀/权限检查；存储 API 和供应商实现隔离 |
| 视频处理 | FFmpeg 容器化 Worker | 负责裁剪/慢放/画幅适配、音轨混合、字幕和成片编码；不在 Web/API 进程渲染 |
| 部署 | Docker；首发优先托管数据库/Redis/OSS + ECS 或等效容器主机 | Web、API、轻任务 Worker、媒体 Worker 可独立扩容；MVP 不要求 Kubernetes |

### 架构取舍

推荐模块化单体，原因是首发需求跨越支付、账本、媒体任务和管理配置，强行拆微服务会增加事务一致性、运维和本地调试成本。Web/API/Worker 分开部署，仍共享一个代码库、领域模型和版本化接口。若媒体并发或供应商调用量增长，可先独立扩容 Worker；只有出现明确的团队边界、吞吐或故障隔离需求后再拆服务。

## 3. 系统上下文与部署架构

```mermaid
flowchart LR
    U[用户浏览器] --> CDN[CDN / WAF / TLS]
    CDN --> WEB[Web 应用\n官网 / 用户后台 / 管理后台]
    WEB --> API[业务 API\nNestJS 模块化单体]
    API --> DB[(PostgreSQL)]
    API --> OUTBOX[(Transactional Outbox)]
    OUTBOX --> QUEUE[(Redis / BullMQ)]
    QUEUE --> AIW[AI Worker]
    QUEUE --> MEDW[媒体 Worker / FFmpeg]
    AIW --> PROVIDERS[文本 / TTS / 视频模型 / Skill 适配器]
    MEDW --> OSS[(私有 OSS / S3)]
    API --> OSS
    PAY[支付宝 / 微信支付回调] --> API
    ADMIN[管理后台操作] --> API
    API --> OBS[日志 / 指标 / 告警]
    AIW --> OBS
    MEDW --> OBS
```

### 网络边界

- 浏览器只访问 Web、业务 API 和通过短期签名授权的对象存储地址；AI、支付、数据库、队列及 OSS 长期凭证永不下发到前端。
- API 与 Worker 使用私有网络访问数据库、Redis 和密钥服务；公网只开放经过 TLS/WAF 的 Web/API 入口及供应商要求的支付回调。
- 出站请求按功能控制：文章导入器仅可访问公网 HTTP/HTTPS；模型适配器访问经过管理员批准的服务商域名；Skill 执行沙箱默认禁止任意出站。
- 开发、测试/预发、生产使用不同数据库、Redis、OSS Bucket、支付凭证和模型密钥。生产素材不得复制到开发环境。

## 4. 应用模块与职责

| 模块 | 主要职责 | 核心边界 |
|---|---|---|
| Identity & Access | 邮箱账户、会话、密码重置、管理员角色与权限 | 所有授权在服务端执行；用户数据按 Workspace 隔离 |
| Public Site & CMS | 首页、套餐、FAQ、Blog、SEO 和站点设置 | 只发布已审核的版本；公开接口不得带出私有用户数据 |
| Catalog & Subscription | 套餐、积分额度档位、账期价格、积分包、订阅状态与续费 | 商品发布生成不可变版本；所有购买保存版本快照 |
| Order & Payment | 订单、支付宝/微信回调、线下待核账、退款、对账 | 支付状态仅由验签回调或授权管理员动作改变 |
| Credit Ledger | 入账、预占、结算、释放、到期、退款冲正和手工调整 | 不可变流水；余额由账本派生/核对，不直接覆盖流水 |
| Project | 项目、文章输入、稿件/音轨/分镜版本和阶段状态 | 每阶段输出保留版本和来源，可从已完成阶段恢复 |
| Article Ingestion | URL 安全抓取、正文抽取、文章图片导入素材库 | 不绕过访问控制；防 SSRF；原始响应和抽取结果可追溯 |
| AI Capability Registry | 文本、TTS、文生视频供应商、密钥引用、价格、能力和版本 | Provider Adapter 统一接口；启用前须测试通过 |
| Skills Registry & Runner | Skill 元数据、版本、演示文件、输入输出协议、执行记录 | Skill 是受控插件，不可在 API 主进程执行不可信代码 |
| Asset Library | 用户素材上传、扫描、元数据、授权、引用、软删除 | 工作区隔离；私有对象；文件状态决定是否可选用 |
| Generation Orchestrator | 将项目阶段转换为幂等异步任务，协调模型、Skill、素材与 Worker | 任务状态由数据库维护；消息队列可重投；输出按版本落存储 |
| Render & Export | FFmpeg 合成、字幕、音轨、画幅适配、质检、导出 | 使用固定输入快照；局部重做只替换受影响镜头/音轨 |
| Admin & Audit | 管理员、用户、订单、文件、积分、模型、Skill、OSS 和系统参数 | 高风险操作权限隔离、二次确认、前后值留审计 |

首发在 API 代码中按领域模块分层，模块之间通过应用服务和稳定的内部 DTO 协作；不得让 Controller、Worker 或模型适配器直接绕过账本/订单领域服务修改业务状态。

## 5. 核心领域数据

### 主要实体

```mermaid
erDiagram
    USER ||--|| WORKSPACE : owns
    WORKSPACE ||--o{ PROJECT : contains
    WORKSPACE ||--o{ ASSET : owns
    WORKSPACE ||--o{ SUBSCRIPTION : has
    PLAN ||--o{ PLAN_CREDIT_TIER : defines
    PLAN_CREDIT_TIER ||--o{ PLAN_PRICE : priced_as
    SUBSCRIPTION ||--o{ ORDER : renewed_by
    SUBSCRIPTION ||--o{ CREDIT_GRANT : grants
    ORDER ||--o{ CREDIT_LEDGER_ENTRY : causes
    PROJECT ||--o{ GENERATION_TASK : runs
    PROJECT ||--o{ SHOT : contains
    SHOT ||--o{ SHOT_CANDIDATE : proposes
    ASSET ||--o{ SHOT_CANDIDATE : selected_for
    GENERATION_TASK ||--o{ CREDIT_LEDGER_ENTRY : reserves
    PROVIDER_CONFIG ||--o{ GENERATION_TASK : uses_version
    SKILL_VERSION ||--o{ GENERATION_TASK : invokes
```

### 实体约束

- **User / Workspace**：MVP 一个用户一个个人 Workspace。所有 Project、Asset、Subscription、Credit Ledger Entry 均带 `workspace_id`；读取和写入均由服务端校验归属。
- **Plan / PlanCreditTier / PlanPrice**：Plan 保存权益和销售状态；CreditTier 保存每月积分数、默认/启用状态和排序；每一积分档位与 `MONTHLY / QUARTERLY / YEARLY` 的价格形成独立价格项。已发布记录不可原地改写，修改产生新版本。每个可售 Plan 恰有一个默认档位，较高档位积分数和同账期价格严格递增。
- **Subscription**：保存 Plan 版本、CreditTier 版本、当前每月额度、账期、起止日期、状态和下一次月度发放时间。续费和升级写入关联订单，不覆盖历史订单快照。
- **CreditBatch / CreditLedgerEntry**：批次记录来源、订阅月、过期时间和剩余金额；不可变流水记录入账/预占/消费/释放/到期/冲正。金额用整数积分；订单金额用 CNY 分整数。
- **Project / ProjectVersion**：保存文章来源和版本、原文/AI 改编模式、稿件版本、音轨版本、画幅和阶段状态；阶段输出不可被后续操作覆盖。
- **Shot / ShotCandidate**：分镜保存稿件时间区间、目标时长、来源引用；候选保存具体 Skill/模型版本或 Asset ID、提示词、入点/出点、时长变速参数、预览对象和确认状态。
- **Asset**：保存归属、Object Key、SHA-256、媒体元数据、扫描状态、许可声明、来源文章、项目引用和删除状态。素材文件不因裁剪或变速操作而被改写。
- **GenerationTask**：保存任务类型、幂等键、任务输入快照、配置版本、供应商任务 ID、成本、重试次数、错误码、输出引用和积分结算关系。
- **ProviderConfig / SkillVersion**：配置有版本号、启停状态、测试结果、调用限制、成本、授权说明及密钥引用。任务引用明确版本，配置更新不改变历史任务。
- **AuditLog**：保存操作者、角色、对象、动作、变更前后摘要、原因、时间和请求追踪 ID；密钥值、口令、原文全文不复制到审计日志。

### 必须成立的数据不变量

1. 已支付订单最多产生一次订阅激活/积分入账；同一支付交易号不可重复入账。
2. 积分可用余额永不为负；任务预占与批次锁定在一个数据库事务中完成。
3. 月度套餐积分批次的 `expires_at` 等于该订阅月结束时刻；积分包批次过期日不晚于绑定订阅的到期日。
4. 任务开始后绑定的供应商配置、Skill 版本、积分规则版本、输入内容和模型参数保持快照。
5. 管理后台发布中的套餐档位必须有唯一默认档，且每个可售周期都有有效价格；不符合约束的版本不得发布。
6. 删除是状态变更和清理工作流，不直接删除被订单、任务或审计引用的数据库记录。

## 6. 文章到视频技术流程

```mermaid
flowchart TD
    A[创建项目 / 选择文章 URL 或正文] --> B[导入任务：安全抓取、解析、图片入素材库]
    B --> C[确认正文版本与来源]
    C --> D[文章理解任务]
    D --> E{配音文本来源}
    E -->|原文| F[保存原文朗读范围/编辑版本]
    E -->|AI 改编| G[生成口播稿并保存版本]
    F --> H[选择 TTS 模型与音色]
    G --> H
    H --> I[TTS 任务与音频时间轴]
    I --> J[生成分镜草稿]
    J --> K[逐镜选择 Skill / B-roll / 视频模型]
    K --> L[镜头候选预览与全部确认]
    L --> M[全片预检与成本确认]
    M --> N[FFmpeg 合成任务]
    N --> O[输出质检 / MP4 / SRT]
```

### 阶段执行规范

1. **文章导入**：先建立 Project 和 `article.import` 任务。输入 URL 必须经过 URL/域名校验、DNS 解析、公网 IP 校验、重定向逐跳校验、响应大小/超时限制和 HTML 内容净化；拒绝 loopback、私网、链路本地、云元数据地址及非 HTTP(S) 协议。解析失败保留任务错误并允许粘贴正文恢复。原文及导入图片入库前记录来源和导入版本。
2. **文章理解与稿件**：模型请求使用 Provider Adapter，输入引用版本化文章对象；请求/响应保存脱敏摘要、供应商、模型版本、token/费用和任务 ID。AI 改编稿以新版本保存，并关联原文片段引用；“直接使用原文”路径不调用口播稿改写模型。
3. **TTS**：用户选择已启用模型/音色，服务端校验该模型能力和限制。首发 Qwen TTS 具体调用参数以供应商适配器为准。若模型提供段落时间戳则存储原始对齐；否则按文本分段合成、记录各段时长后拼接，满足段/句级时间轴。每次生成使用新任务和新音频版本。
4. **分镜**：分镜任务输入已确认稿件、音轨和时间轴快照，输出镜头段落、动作描述、提示词候选、目标时长和建议能力；生成阶段不自动决定作者选择的 Skill 或 B-roll 素材。
5. **Skill 镜头**：用户选择指定版本并查看该版本演示文件。执行器按版本 manifest 校验 JSON Schema 输入，向隔离 Runner 提交任务；Runner 返回标准化视频对象、时长、画幅、缩略图、日志摘要和费用元数据。无有效演示、协议不兼容或测试失败的版本不可选。
6. **B-roll 镜头**：选择器只返回当前 Workspace 可用素材。源素材长于镜头目标时保存 `in_point/out_point`，弹出时间线裁剪预览；短于目标时保存非破坏性变速参数 `playback_rate = source_duration / target_duration`，由合成阶段拉伸到目标时长；等长直接引用。所有派生处理引用原对象，不改写素材。
7. **文生视频镜头**：任务快照包含模型版本、提示词、输入参考图、画幅、时长、质量档位及预计积分；用户可预览候选并确认。模型异步回调必须通过签名校验或主动查询确认最终状态。
8. **全片合成**：验证所有镜头已确认/明确跳过、音轨与时间轴有效、输出规格兼容、许可提示完成、积分预占成功。Render Worker 按镜头时间轴裁切/拼接画面、叠加字幕、混合配音及可选 BGM、输出中间文件和 MP4，完成后执行媒体探测、音视频时长、分辨率、黑帧/空轨等质检。

## 7. 异步任务、状态与可靠性

### 任务创建模式

所有耗时超过普通 HTTP 请求时限的操作都使用异步任务。API 创建任务时，在一个 PostgreSQL 事务中：

1. 校验项目状态、用户权限、模型/Skill 可用性和当前计费规则版本。
2. 校验幂等键；重复提交返回已有任务，而非新建任务。
3. 预估积分并锁定对应积分批次，写入预占账本交易。
4. 写入 GenerationTask 和 Outbox Event。
5. 提交事务后由 Outbox Dispatcher 发布到 Redis 队列。

此顺序避免“积分已预占但队列消息没写入”或“任务已入队但数据库事务回滚”。Worker 接收消息后以 task ID 幂等领取任务；重复消息只会读取并继续该任务，不会重复调用供应商或重复扣分。

### 队列划分

| 队列 | 任务示例 | Worker 约束 |
|---|---|---|
| `ingest` | URL 抓取、正文抽取、图片导入 | 网络超时、最大响应体、出口域名白名单 |
| `text-ai` | 文章理解、改编稿、分镜规划 | 按供应商并发/速率限流；超时和重试配置化 |
| `tts` | 试听、整段合成、局部合成 | 长任务轮询或回调；记录音色/模型版本 |
| `shot-generation` | 文生视频、Skill Runner | 按模型/Skill 并发及配额限流 |
| `media` | 素材转码、缩略图、病毒扫描、时长适配 | 受 CPU/内存/磁盘配额约束，单独扩容 |
| `render` | 全片合成和质检 | 单任务独立临时目录；优先级/并发数配置化 |
| `maintenance` | 月度积分发放、积分到期、订单过期、物理清理 | 数据库锁和幂等键保证重复执行安全 |

### 状态约束

- GenerationTask：`QUEUED → RUNNING → SUCCEEDED | PARTIAL_SUCCESS | FAILED | CANCELLED | UNKNOWN_PROVIDER_STATE`。未知状态保持积分预占，查询供应商任务后再结算。
- Provider attempt 与产品任务分开记录。一次用户重试创建新的 attempt/task 和积分预占；同一 attempt 的网络重试不得重复收费或创建重复产物。
- 任务重试按错误分类：临时网络/限流可指数退避；参数错误/不支持能力不自动重试；超出预算/用户取消停止后续阶段。最大次数、超时和退避策略可配置。
- WebSocket/SSE 仅用于状态推送；浏览器重新连接后必须能从 REST API 读取权威任务状态。
- 取消是异步请求：尚未提交供应商时释放预占；已受理供应商时先尝试取消并查询最终状态，再按 PRD 的失败/取消计费规则结算。

## 8. 积分、订阅与支付一致性

### 积分账本事务

- 所有积分都来自不可变账本交易。每个用户/Workspace 同时维护可快速查询的汇总余额，但账本是审计和重建依据；周期性对账校验汇总余额。
- 预占事务锁定 Workspace 积分账户及相关 CreditBatch（`SELECT ... FOR UPDATE`），按后台配置的消耗顺序分批预占。事务必须同时写明细预占和余额变化；并发任务不能消费同一积分。
- 任务完成按成功阶段结算实际积分，多余预占释放。平台承担供应商故障成本时仍记录平台成本，但释放用户积分。已成功产出且用户主动重做/取消或用户输入导致供应商实际收费，按任务快照和 PRD 结算规则扣分。
- 退款、人工调整、到期清零通过反向/到期流水表达，禁止直接更新历史交易或将余额调为负数。
- 月度发放任务使用唯一键 `(subscription_id, subscription_month_index, grant_type)`；积分过期使用批次唯一键。定时任务重复执行不得重复发放或清零。

### 订阅账期与积分档位

- 支付订单固化 `plan_version_id`、`credit_tier_version_id`、`billing_period`、周期 CNY 价格、积分额度、币种及积分有效期策略。
- 订单成功后激活订阅：首个订阅月立即发所选档位积分，后续订阅月由调度任务在每月起始时幂等发放。每批积分到所属订阅月结束即过期；季度/年度积分不跨月结转。
- 提前续费订单从现有到期时间顺延一个/三个/十二个自然月，不更改当前订阅月积分过期时间。仍有效的积分包批次随订阅最终到期时间顺延，已过期批次不可恢复。
- 同周期升级先锁定 Subscription，读取当前商品规格、目标规格和当前计费区间，生成升级报价快照。按 PRD 公式计算差价及当月积分补发；支付成功的唯一事件再原子写入升级记录和补发积分，支付失败/过期不改变当前规格。并发升级以 Subscription 版本号/CAS 避免旧报价覆盖新状态。

### 支付状态处理

```mermaid
sequenceDiagram
    participant U as 用户
    participant API as 业务 API
    participant DB as PostgreSQL
    participant P as 支付渠道
    participant A as 管理员
    U->>API: 创建套餐/积分包订单
    API->>DB: 保存商品快照与 24h 截止时间
    API-->>U: 返回订单号和支付方式
    U->>P: 支付宝/微信付款
    P->>API: 支付结果回调
    API->>DB: 验签、校验金额、幂等更新订单
    API->>DB: 同事务激活订阅/入账积分
    U->>API: 线下订单已转账声明
    API->>DB: 订单转为待人工核账
    A->>API: 核对到账并确认
    API->>DB: 审计并同事务激活/入账
```

- 在线支付回调先验签，再校验商户号、币种、订单号、渠道交易号、应付金额与支付金额；事务中记录唯一 `provider_transaction_id` 并更新订单。回调响应成功前确保数据库已持久化。
- 不信任浏览器返回的“支付成功”。用户页面以服务端订单查询结果为准。
- 线下转账声明和附件仅产生待核账状态；授权管理员确认时必须输入核验依据。重复点击确认通过订单状态 CAS 和唯一 ledger reference 阻止重复入账。
- 订单默认 24 小时过期。过期任务与支付回调并发时，数据库事务根据支付事件发生时间、渠道交易号和订单状态转入成功或对账异常，禁止静默重复履约。
- 退款原则上禁用用户自助入口。授权管理员手动退款后按渠道结果确认退款；成功后终止关联订阅，冲回尚未使用的关联积分，保存已消费部分的人工核算记录和审计。
- 每日对账报告对比本地订单、渠道账单和线下核账记录，输出金额/状态不一致清单供管理员处理。

## 9. Provider 与 Skill 接口

### Provider Adapter

文本、TTS、文生视频模型均通过 Provider Adapter 隔离具体厂商 API。领域服务只依赖统一接口，不直接依赖某厂商 SDK：

```ts
interface TextProvider {
  analyzeArticle(input: AnalyzeArticleInput, context: ProviderContext): Promise<ProviderTaskResult<AnalysisResult>>;
  generateScript(input: GenerateScriptInput, context: ProviderContext): Promise<ProviderTaskResult<ScriptDraft>>;
  generateStoryboard(input: StoryboardInput, context: ProviderContext): Promise<ProviderTaskResult<StoryboardDraft>>;
}

interface TtsProvider {
  synthesize(input: TtsInput, context: ProviderContext): Promise<ProviderTaskResult<AudioArtifact>>;
  listVoices?(context: ProviderContext): Promise<VoiceDefinition[]>;
  previewVoice?(input: VoicePreviewInput, context: ProviderContext): Promise<AudioArtifact>;
}

interface VideoProvider {
  submit(input: VideoShotInput, context: ProviderContext): Promise<ProviderTaskHandle>;
  getStatus(providerTaskId: string, context: ProviderContext): Promise<ProviderTaskStatus>;
  cancel?(providerTaskId: string, context: ProviderContext): Promise<void>;
}
```

Provider 接口需统一表达同步/异步结果、供应商任务 ID、失败分类、供应商费用、实际用量、媒体元数据和可重试建议。配置存储供应商密钥的 Secret Reference，不在普通数据库字段、日志或 API 响应保存明文。

### Skill 包协议与执行隔离

Skill 上传包至少包含 `manifest.json`、版本号、展示元数据、输入/输出 JSON Schema、能力/规格声明、商用许可说明和可播放演示资产。管理员上传后依次进行文件安全扫描、元数据校验、演示播放校验、兼容性测试和发布审批。每次发布产生不可变 SkillVersion。

执行采用专用 Skill Runner：

- 运行容器/微虚机使用非 root 用户、只读基础文件系统、隔离临时目录、CPU/内存/时间/磁盘上限。
- 每个任务只获得短期、单对象读写凭证；不获得数据库、支付或模型供应商主密钥。
- 默认禁止任意网络访问；必要供应商调用经平台代理和域名白名单完成。
- 输入输出按 JSON Schema 校验；输出文件经媒体探测、恶意文件扫描和对象存储隔离区验证后才进入用户候选列表。
- Worker 不直接加载管理员上传的可执行包到 API/Web 进程。未实现隔离 Runner 前，只能启用由平台内置 adapter 支持的 Skill 类型。

## 10. 文件上传、媒体与删除

### 上传与访问

1. 浏览器申请上传授权时提交文件名、声明类型和大小；API 校验用户额度、文件类别、大小上限并生成不可预测 Object Key。
2. API 返回短时、限定单对象/方法/大小的签名上传 URL；文件直传私有 OSS，不经过 Web API 中转。
3. 上传完成后客户端通知 API。系统对对象做大小/哈希校验、魔数 MIME 识别、病毒扫描、媒体探测和缩略图生成；完成前 Asset 状态为 `PROCESSING`，不得用于镜头。
4. 访问私有文件时服务端先校验 Workspace 和 Asset 状态，再签发短期下载/预览 URL。管理端查看敏感内容需要专门权限并记录访问审计。
5. 文章导入的图片创建用户 Asset，保存 `source_article_id` 和来源 URL；默认不进入镜头。用户选择后仍需完成授权确认。

### B-roll 与渲染

- B-roll 原文件保持只读；分镜引用通过 `asset_id + trim_start + trim_end + target_duration + playback_rate` 表达。
- 长视频剪辑窗口存储准确到毫秒的入出点；短视频按 PRD 的变速公式将选中片段延展至目标时长。FFmpeg Worker 负责执行，预览与最终渲染须复用同一套适配参数。
- Worker 临时工作目录在任务结束后清理；输出写入新的对象 Key，完成媒体探测后才标记为可下载。
- 项目/账户删除创建 DataDeletionTask，先停止新访问和新任务，再按引用检查、软删除等待期、对象删除、备份生命周期和第三方可删除 API 逐项执行。订单、支付、积分和审计记录按 PRD 保留规则脱敏/保留，不因用户内容删除而破坏对账。

## 11. REST API 轮廓

API 前缀建议 `/api/v1`，使用 OpenAPI 生成文档和前端客户端。统一返回 `request_id`；错误包含稳定 `code`、可读 `message` 和必要字段级错误。金额使用整数分；日期使用带时区 ISO 8601；所有写接口支持必要的 Idempotency Key。

| 资源 | 代表接口 | 说明 |
|---|---|---|
| 账户 | `POST /auth/register`、`POST /auth/login`、`POST /auth/password/reset` | 邮箱首发不验证；限制失败次数，重置链接单次且短时有效 |
| 套餐 | `GET /catalog/plans`、`GET /catalog/plans/{id}` | 返回已发布套餐、默认档位、积分档位和可售周期价格 |
| 订阅/报价 | `POST /subscriptions/quote`、`POST /subscriptions`、`POST /subscriptions/{id}/upgrade-quote`、`POST /subscriptions/{id}/upgrade` | Quote 返回价格快照/过期时间；升级需确认并创建关联订单 |
| 积分包 | `GET /catalog/credit-packs`、`POST /credit-pack-orders` | 后端校验订阅有效；显示绑定订阅及到期时间 |
| 订单/支付 | `POST /orders`、`GET /orders/{id}`、`POST /orders/{id}/transfer-declared`、`POST /webhooks/payments/{provider}` | Webhook 无用户会话，以验签授权；手工核账使用管理端 RBAC API |
| 积分 | `GET /credits/balance`、`GET /credits/ledger`、`GET /credits/expiring` | 只读账本投影和批次到期信息 |
| 项目 | `POST /projects`、`GET /projects/{id}`、`PATCH /projects/{id}`、`POST /projects/{id}/article-import` | 所有资源检查 Workspace 所有权 |
| 稿件/TTS | `POST /projects/{id}/script-drafts`、`POST /projects/{id}/tts-tasks`、`GET /tasks/{id}` | 异步任务返回 task ID；输入引用具体项目版本 |
| 分镜/镜头 | `POST /projects/{id}/storyboard-tasks`、`PATCH /shots/{id}`、`POST /shots/{id}/candidates`、`POST /projects/{id}/shots/confirm-all` | 单镜生成、预览、确认和全量检查均由后端校验状态 |
| 素材 | `POST /assets/upload-authorizations`、`POST /assets/{id}/complete`、`GET /assets`、`DELETE /assets/{id}` | 上传直传 OSS；删除为软删除/清理任务 |
| 合成 | `POST /projects/{id}/render-tasks`、`GET /projects/{id}/exports` | 启动前校验完整性并预占积分 |
| 管理后台 | `/admin/users`、`/admin/plans`、`/admin/models`、`/admin/skills`、`/admin/orders`、`/admin/settings` | 每个 action 在服务端按权限检查并记录审计 |

具体 DTO、字段级校验、分页、过滤、错误码和 OpenAPI schema 由接口契约任务补齐；不得仅在前端实施权限、积分和订单校验。

## 12. 安全、隐私与权限

- 认证：推荐短期 Access Token + HttpOnly/Secure/SameSite Cookie 的 BFF/session 模式；CSRF Token 防护写请求；密码使用 Argon2id 或等效强哈希；登录、注册、密码找回限速并监控撞库行为。
- RBAC：角色/权限在 API 层强制验证；超级管理员、运营管理员和只读审计员按 PRD 分权。禁止仅靠前端隐藏按钮实现授权。
- Workspace 隔离：查询必须从可信会话解析 Workspace；禁止接收客户端传来的 `workspace_id` 后直接用于拼查询。高风险查询可辅以 PostgreSQL Row-Level Security。
- SSRF：文章 URL、外部预览图和供应商回调目标做协议、DNS、IP、重定向和响应限制；禁止访问云元数据/内网管理地址。
- 上传：文件名不作为对象 Key；MIME 使用魔数校验；限制扩展名、大小、压缩炸弹、视频容器及解码资源；未扫描文件不提供公开读权限。
- 凭证：支付、模型、OSS 密钥使用云 Secret Manager/KMS 或等效密钥服务托管；数据库只保存引用和掩码。轮换、测试和查看行为留审计。
- 内容隐私：正文和文件默认私有；日志禁止写入完整文章、TTS 正文、密码、支付密钥或临时签名 URL。运维访问生产内容按最小权限授权并留痕。
- 数据加密：外部访问 TLS；数据库、对象存储、备份静态加密；支付/模型请求保留最少必要字段和可配置期限。
- 管理安全：管理员建议启用 MFA；角色变更、线下确认、退款、用户暂停、密钥更新、文件限制和 Skill 发布须二次确认并记录审计。

## 13. 部署与运行环境

### 推荐首发部署（待确认）

```mermaid
flowchart TB
    Internet[公网] --> WAF[WAF / CDN / TLS]
    WAF --> Web[Web 容器 × 2]
    WAF --> API[API 容器 × 2]
    API --> RDS[(托管 PostgreSQL 主备)]
    API --> Redis[(托管 Redis)]
    API --> OSS[(私有 OSS Bucket)]
    Redis --> Worker[AI / Ingest Worker]
    Redis --> Media[独立媒体 / Render Worker]
    Worker --> Model[模型供应商 API]
    Media --> OSS
    API --> Secrets[Secrets / KMS]
    API --> Logs[集中日志 / 告警]
    Worker --> Logs
    Media --> Logs
```

首发可优先使用阿里云 ECS（Web/API/Worker 容器）、RDS PostgreSQL、托管 Redis、OSS、CDN/WAF 和 KMS/Secrets Manager；具体地域、规格、主备、网络和预算由工程负责人基于预估并发与供应商合规评审确认。若团队已有标准云平台，沿用现有平台，但需满足私有网络、备份、密钥托管、对象私有读和 Worker 独立扩容要求。MVP 不要求 Kubernetes；Docker Compose 适合本地开发/单机验收，不作为高可用生产方案。

### 环境与发布

- 环境至少 `local / test / staging / production`；Staging 使用沙箱支付、独立测试模型凭证和独立存储 Bucket。
- CI 执行 lint、类型检查、单元/集成测试、依赖漏洞扫描、容器构建和数据库迁移检查；镜像使用不可变 tag，生产按审批部署。
- 数据库迁移采用向前兼容的 expand/migrate/contract；应用回滚不得要求回滚已产生的订单/账本流水。
- Web/API 可滚动发布；Worker 先停止领取新任务、等待/续租当前任务，再替换版本。任务 payload 需兼容至少一个部署滚动窗口。
- 生成 Worker 限制并发和临时磁盘占用；媒体队列与普通 AI 队列资源隔离，避免一次长视频合成耗尽 API 主机资源。

## 14. 监控、备份与故障恢复

- 日志为结构化 JSON，统一关联 `request_id / user_id（内部 ID）/ workspace_id / project_id / task_id / order_id / provider_task_id`；用户文本、凭证和访问令牌需脱敏。
- 指标覆盖 API 错误率/时延、队列深度/等待、任务成功率/失败分类、供应商耗时和成本、订单回调延迟、待人工核账数量、积分账本差异、OSS 上传失败、渲染耗时/磁盘使用、月度积分发放/过期失败。
- 告警至少覆盖队列持续积压、Worker 心跳丢失、支付回调验签异常、账本对账差异、模型连续失败、磁盘水位、数据库连接/复制延迟和备份失败。
- PostgreSQL 启用自动备份和时间点恢复；OSS 配置版本控制/生命周期并按合规要求保留备份。需定期执行恢复演练并记录 RPO/RTO 实测，不在目标未测前对外承诺 SLA。
- 供应商不可用时通过断路器/速率限制暂停新调用，用户任务标记可恢复失败；不得丢失任务、重复扣分或把供应商故障成本隐式转给用户。
- 数据库/Redis/OSS 配置切换先在 Staging 验证；Redis 队列可重建，业务任务状态和账本不得只存在 Redis。

## 15. 测试策略

| 层级 | 必测范围 |
|---|---|
| 单元测试 | 积分到期/续费/升级公式、价格与档位选择、权限策略、任务状态机、Provider 错误分类、素材时长适配 |
| 数据库集成测试 | 并发积分预占、账本非负、唯一回调入账、月度积分发放/过期幂等、24 小时订单关闭和竞态 |
| Provider 契约测试 | Adapter 输入输出、异步状态轮询/回调、超时/限流/费用未知处理；使用 mock 和供应商沙箱 |
| Skill 安全/协议测试 | Manifest Schema、演示资产校验、恶意包扫描、CPU/内存/网络限制、输出文件探测和超时清理 |
| 媒体集成测试 | B-roll 长/短/等长时长边界、非破坏性剪辑、字幕/音轨时间轴、画幅/分辨率、输出可解码和临时目录清理 |
| API/权限测试 | 未登录、跨 Workspace IDOR、普通用户访问管理 API、线下核账/退款越权、短期对象 URL 过期 |
| E2E | 注册→购买档位套餐→线上/线下支付→积分到账→项目导入→原文/改编稿→TTS→混合三种镜头→全部确认→合成/下载→订单/账本核对 |
| 故障注入 | 重复支付回调、超时但供应商已生成、Redis 重启、Worker 崩溃重投、数据库事务回滚、OSS 短时不可用、订单过期与回调并发 |

## 16. 推荐开发顺序与交付物

1. **工程底座**：仓库/CI、Web/API/Worker 骨架、PostgreSQL 迁移、Redis Outbox、认证/Workspace/RBAC、审计、错误码和 OpenAPI。
2. **商业闭环**：套餐/积分额度档位和三种账期价格、订单、支付宝/微信沙箱、线下核账、积分批次/账本、订阅月度发放/到期、退款例外和对账。
3. **媒体基础**：OSS 私有上传、扫描、Asset Library、图片导入、FFmpeg 素材预览/适配、删除工作流。
4. **文章到音频**：URL 安全导入、正文版本、原文/改编稿两条路径、文本 Provider、TTS Adapter、音色目录和时间轴。
5. **分镜能力**：分镜生成、Skill Registry/隔离 Runner、B-roll 选择、视频 Provider Adapter、候选/版本/批量确认。
6. **合成与交付**：FFmpeg render、字幕/音轨、质检、MP4/SRT、断点恢复、积分最终结算。
7. **运营与上线准备**：官网/Blog、套餐卡档位选择、管理员模型/支付/OSS/Skill 设置、指标/告警/备份恢复演练和安全验收。

每阶段交付源代码、数据库迁移、OpenAPI 更新、自动测试、配置项说明、运行/回滚手册和验收记录。支付、积分账本、文件权限和 Skill Runner 必须先通过安全与幂等测试，才能接入真实凭证或公开销售。

## 17. 开工前工程负责人需确认

以下不是产品规则缺失，而是实施环境/工程决策：

- 是否采纳 Next.js + NestJS + PostgreSQL + Redis/BullMQ + FFmpeg 的推荐栈，或团队已有标准栈。
- 首发部署云、地域、网络边界、托管服务、预算、生产 RPO/RTO 与预计用户/任务并发。
- OSS 服务商、Bucket/地域、CDN 域名、签名 URL 时限、备份和删除生命周期。
- 用户文件及项目产物保留窗口、订单/财务/审计数据保留期限；需与 PRD 隐私合规条目及实际适用法规核对。
- TTS 模型的供应商 API 协议、异步/同步行为、音色 ID、时间戳/分段能力、限额和错误码；Qwen 具体调用能力须以账号测试结果为准。
- 首批文本/文生视频供应商、商用许可、可用模型/规格、回调安全和单位成本。
- Skill 包允许的执行类型；自定义可执行文件上线前需完成隔离 Runner 安全评审。
- 支付商户资料、异步通知地址、沙箱/生产切换、对账频率和退款授权角色。
- 套餐升级报价的按自然日取整口径、升级中途支付单过期和支付回调竞态处理；本方案明确了计算公式，金额和积分取整规则按 PRD 执行。
- 生产默认媒体规格、文章/文件上限、队列并发和任务超时，按 PRD 管理后台可配置并在上线前冻结。

## 18. PRD 与技术方案一致性

实现必须以 PRD v2.3 作为可见行为和商业规则的权威来源；若本文与 PRD 有冲突，产品行为按 PRD，架构/实现约束按经工程负责人确认的技术方案。涉及自动扣费、积分有效期、订单履约、退款、用户文件访问或 Skill 执行的实现变更，需先更新相应产品/安全决策并留审计，不可由开发自行改变。
