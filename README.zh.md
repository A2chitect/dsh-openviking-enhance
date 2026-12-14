# dsh-openviking-enhance

[English](README.md) | 中文

**v0.3.2** · [更新记录](CHANGELOG.md)

把本地 [OpenViking](https://docs.openviking.ai) 记忆服务接进 DeepSeek Harness
（DSH）的 Web 界面：左侧边栏的 OpenViking Studio 面板、输入框下方的 commit 状态
胶囊与 diff 浏览器、每条回复下方的召回解释，以及回答「记忆为什么没生效」的
「记忆健康」页。

不需要给 DSH 或 OpenViking 插件打补丁——它就是一个普通的 DSH bundle。

## 功能

**在 DSH 里用 OpenViking Studio。** 左侧边栏最后一行点开，主区域直接加载
OpenViking 服务自带的 Studio 界面，浏览记忆、会话、检索都不用离开 DSH 或另开浏览器。

**每个会话的 commit 状态。** OpenViking 是按「提交（commit）」写入记忆的：会话的
对话轮次累积到 token 阈值（或会话结束）时归档一次，并抽取其中的记忆。输入框下方的
胶囊告诉你当前会话处在哪一步：

| 胶囊 | 含义 |
| --- | --- |
| `OV · 未提交` | 本会话还没有内容被提交 |
| `OV · 12.3k/20k` | 正在累积，接近提交阈值 |
| `OV · 抽取中…` | 正在归档并抽取记忆 |
| `OV · 3 次提交` | 已提交 3 次 |
| `OV · 抽取失败` | 最新一次提交已归档，但记忆抽取失败 |
| `OV · 已取消` | 最新一次提交在抽取记忆前被取消 |
| `OV · 不可用` | 连不上本地 OpenViking 服务 |

点开胶囊可以看到：

- **时间线**：最近 3 次提交分别发生在什么时候、抽取成功还是失败、各新增/更新/删除了多少条记忆
  （其余一次点击展开）；
- 点某一次提交，打开 **diff 浏览器**：按新增/更新/删除筛选，展开任意变更看前后文本与
  行级 diff，复制 `viking://` URI，或把整次提交导出为 JSON：

  ![提交 diff 浏览器中展开的一条更新](assets/v03-after-commit-updated.png)
- **抽取失败**的时间、服务端错误和 task id（task 记录尚未被清理时），并可复制错误。
  比最新提交更早的失败仍会列在这里，但不会改变胶囊状态。

面板和胶囊都只读——本插件不会向 OpenViking 提交、写入或删除任何东西。

**这个会话检索到了什么。** 右侧边栏多一个「记忆召回」tab：显示当前会话会被
OpenViking 拉进上下文的记忆——检索用的那句话（默认是本会话最近一次提问，也可以自己输入）、
三个来源（记忆 / 资源 / 技能）里每条命中的分数（按高低从红到橙到绿分级）、文件名、
类型（`entity`、`event` 等）与摘要——完整 `viking://` 路径悬停可见，点开任意一条可看全文——
以及服务端给出的检索计划。从右侧边栏的 `+` 引导页打开，和该栏本身一样是按会话的。

![已完成回复下方的「记忆来源」卡片](assets/v03-after-explain.png)

**这条回复为什么用了那条记忆？** 每条已完成的回复下方多一个「记忆来源」入口。展开后
会用该轮提问重放服务端的上下文接口，显示提问、每条命中的分数、类别、`viking://` URI、
读取层级与来源、token 预算（已用/上限）、配额、层级统计、排除、跨轮去重、检索计划，
以及服务端组装的注入块。

卡片会明确说明这是**重放**：DSH 不保留记忆插件注入的原始文本，假装展示历史注入只会
误导人。没有上下文接口的旧服务端会退回逐目标检索，并说明原因。

入口默认独占一行。如果希望它和回复自己的复制 / 点赞 / 分叉按钮同排（这是
[issue #9](https://github.com/A2chitect/dsh-openviking-enhance/issues/9) 里的建议），
在 Configure 表单里把 `recallExplainPlacement` 选为 `actions`：入口会变成该行里的带文字
chip（图标 + 「记忆来源」文字，首次打开卡片后才带上命中条数），排在 token 用量之后、
时间戳之前；同一张卡片改为浮层展示，字号与对话内的卡片一致——键盘可打开，点击外部、
按 Esc 或卡片上的关闭按钮都会收起，窄屏则回落到独占一行。两种布局都只有在打开卡片后
才会发起请求。它使用的 `assistant-actions` 槽位在 DSH 0.2.0-rc.2、0.2.1-rc.5
与 0.2.2-rc.5 中都存在；浮层通过 shell 自带的 `react-dom` 渲染，已在 0.2.2-rc.5 上验证。

![与操作按钮同排的「记忆来源」chip](assets/v031-after-actions-turn-footer.png)

![右侧边栏的「记忆健康」页：会话日志与 Doctor](assets/v03-after-health.png)

**这个会话到底被捕获了吗？** 右侧边栏新增「记忆健康」页，区分五种过去只能靠猜的状态：
没有捕获到消息、已捕获但未提交、提交后抽取中、抽取失败、写入正在本地排队（以及正常的
已提交）。页面显示消息数、待提交 token 与阈值、提交次数、最近提交/自动提交、最近任务，
以及一条带时间戳的活动时间线。它还会读取官方插件本地 pending 队列的**数量、类型和时间**
（绝不读取 payload）。

**为什么记忆不生效？** 同一个页面里有 **Doctor**：地址、健康、服务端版本、身份、
已挂载记忆插件的版本与生效的召回/捕获/提交设置、每个连接字段来自哪一层（profile 覆盖、
环境变量、`ovcli.conf`/`.local` 或默认值），以及上下文接口、规则检索、技能、`fs/stat`
与召回观测的真实探测，并列出模型可见的 `mcp__openviking__*` 工具。两代记忆插件都能识别：
`<1.0` 直接读它的 Cordis 服务；`1.0+` 重写后不再提供服务，Doctor 改为从 profile 行与
插件自己读取的配置层解析设置，并把「运行状态无法内省」单独报为一项，而不是误报「未挂载」。
每项检查都会指出可能的修复方向，诊断 JSON 和 `curl /health`
一键复制；API key 不会出现在任何报告里。

![Doctor 的检查项与能力探测](assets/v03-after-doctor.png)

插件在 **Plugins** 页的详情里也有一块健康摘要，不打开会话就能先回答「它正常吗」。

![嵌在 DSH 界面里的 OpenViking Studio 面板](assets/studio-panel.png)

Studio 面板、打开它的侧边栏行，以及输入框下方的提交状态胶囊。

## 前置条件

| | |
| --- | --- |
| DSH | 0.2.0-rc.2 或更新（desktop / web profile 均可；已在 0.2.0-rc.2、0.2.1-rc.5、0.2.2-rc.1 实测） |
| OpenViking | 需要一个本地服务，实测 0.5.1.1–0.5.3（0.5.3 含上下文接口）。Studio 由同一端口的 `/studio/` 提供 |
| 记忆插件 | 建议装 `@openviking/dsh-memory-plugin`——会话提交由它完成。两代插件都支持（`<1.0` 通过 `openvikingMemory` 服务，`1.0+` 通过 profile 行与插件配置文件）。不装也能用，只是看不到提交阈值进度 |

## 安装

从 Plugins 页安装（Add plugin → 填包名或 tarball），或：

```bash
# 从 npm 装
dsh plugin --profile desktop add dsh-openviking-enhance

# 或从最新 release 装预构建 tarball
dsh plugin --profile desktop add https://github.com/A2chitect/dsh-openviking-enhance/releases/latest/download/dsh-openviking-enhance.tgz
```

直接用 Git 地址安装会被 pnpm 拒绝（这个包声明了构建脚本，pnpm 在得到允许前一律不放行），
所以源码目录要打成 tarball 再装——客户端半部分是**预构建产物**，源码安装等于装了个没东西可加载的壳：

```bash
pnpm pack && dsh plugin --profile desktop add ./dsh-openviking-enhance-<版本>.tgz
```

安装后**重启一次 DSH 应用**（宿主部分在启动时加载）。卸载：

```bash
dsh plugin --profile desktop remove dsh-openviking-enhance
```

## 配置

默认值适配标准本地环境，**开箱无需配置**。要改的话，打开侧边栏的 **Plugins** 页，找到本插件，
点它那一行的 **Configure**：表单包含下表的全部字段，地址旁边有 **检测** 按钮可以在保存前先试连，
每个字段还有 **默认** 按钮——它是清除覆盖、恢复继承，而不是写入一个空值。

同样的设置也仍然可以手写在 profile 的 patch 文件
（`~/.dsh/profiles/desktop/cordis.patch.yml`）里 `openviking-enhance` 这一行下面：

```yaml
- id: openviking-enhance
  name: 'dsh-openviking-enhance'
  config:
    endpoint: http://127.0.0.1:1933
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `endpoint` | 读 `~/.openviking/ovcli.conf`，否则 `http://127.0.0.1:1933` | OpenViking 地址 |
| `apiKey` | 读 `ovcli.conf` | 仅在服务端开启鉴权时需要 |
| `account` / `user` | `default` / `default` | 读取记忆所用的身份 |
| `studioPath` | `/studio/` | Studio 在该地址下的路径 |
| `cacheTtlMs` | `2500` | 状态结果的缓存时长 |
| `recallCacheTtlMs` | `15000` | 单次检索结果的缓存时长 |
| `showSidebarEntry` | `true` | 界面开关：左侧边栏里的 OpenViking 入口 |
| `showCommitStatus` | `true` | 界面开关：输入框下方的提交状态胶囊 |
| `showRecallPanel` | `true` | 界面开关：右侧边栏的「记忆召回」tab |
| `showRecallExplain` | `true` | 界面开关：每条回复下方的「记忆来源」入口 |
| `showHealthPanel` | `true` | 界面开关：右侧边栏的「记忆健康」tab 与插件详情页健康摘要 |
| `recallExplainPlacement` | `turnTail` | 「记忆来源」入口位置：独占一行（`turnTail`），或收成原生操作条里的 chip（`actions`，窄屏回落为独占一行） |

![插件配置表单里的五个界面开关与「记忆来源」位置选择](assets/v031-after-settings.png)

五个**界面开关**分别控制这五个入口，旁边的位置下拉框决定「记忆来源」入口画在哪里。
它们都**保存后立即生效**——界面会当场挂载、卸载或移动对应入口，不需要重载窗口或
重启应用。**Configure** 表单本身永远不会被隐藏，所以关掉的入口随时可以在这里重新打开。
隐藏左侧入口会一并卸载 Studio 页面（重新打开后重新加载）；隐藏召回 tab
后不再提供该页，已打开的召回页会在回到对话时自动收起（若它在后台分屏里、不是激活页，
则需要手动关闭——框架没有提供枚举标签页的接口）。

## 常见问题

**侧边栏没有 OpenViking 行，或输入框下方没有胶囊。**
先看插件自己的开关（Plugins → 本插件 → **Configure** → 「界面」）：某个入口可能被关掉了，
而且五个开关互相独立。否则是客户端部分没加载：重载窗口（⌘R）即可，仍然没有就重启应用。

**我把 OpenViking 行 / 胶囊 / 召回 tab / 记忆来源 / 记忆健康关掉了，想找回来。**
打开 **Plugins** → *dsh-openviking-enhance* → 它那一行的 **Configure**，把开关打开再保存。
即使五个入口全都隐藏，这个配置表单也始终可用。

**面板提示连不上 OpenViking。**
先起服务并直接验证：`curl http://127.0.0.1:1933/health`。面板会显示它尝试的地址，
`endpoint` 不是默认值时这个信息很有用。

**胶囊显示「抽取失败」。**
归档成功了，但 OpenViking 没能把它变成记忆——那部分记忆不在你的库里。点开胶囊看
服务端返回的原因，通常是 `~/.openviking/ov.conf` 里抽取所用模型的问题。

**回复里没有出现某条记忆，或召回为空。**
打开「记忆健康」→ **Doctor**：它会区分服务不可达、记忆插件未挂载或被禁用、召回/捕获
被关闭、提交阈值未知、旧服务端没有上下文接口、以及本地写入队列。然后到「记忆召回」
tab 用同一句话再检索一次，看服务端自己的排序。

**胶囊显示 token 数而不是提交次数。**
说明没装（或没启用）`@openviking/dsh-memory-plugin`，或读不到它的设置，插件无从得知
提交阈值。提交本身照常发生，
只是少了进度分母。

**时间线只有 3 条。**
这是默认值，点「显示全部」展开。

**右侧边栏里没有召回 / 记忆健康 tab。**
该 tab 从右侧边栏自己的 `+` 引导页进入，且需要重载窗口后才会出现（客户端部分是页面加载时
取用的文件）。若 DSH 低于 0.2.0-rc.2，它没有右侧边栏可供挂载：这些行会被跳过，
Studio 面板和胶囊照常工作。

**改了代码但界面没变化。**
两半的加载方式不同：客户端部分重载窗口即可，宿主部分必须重启应用。

## 说明

- 本插件自身的界面文字**跟随应用语言**：内置中英两套文案，读取 DSH 设置的语言，
  切换应用语言即切换本插件的文案；其他语言退回英文。
- OpenViking 会定期清理 commit 任务记录，所以失败列表只覆盖最近的提交；归档文件
  本身是永久的。
- 插件的内部接口只接受本机 loopback 且来自 DSH 窗口自身来源的请求。
- `assets/` 里的 v0.3 与 v0.3.1 截图来自 `scripts/screenshot-fixture.mjs` 的替身服务与
  mock 模型，浅色主题、1440×900 视口，使用同一套封闭的 DSH 0.2.2-rc.5 运行时与同一
  流程；`v03-before-*` / `v031-before-*` 分别是已发布的 v0.2.3 / v0.3.0 构建，
  `*-after-*` 是各版本发布的构建。截图不含真实记忆数据或账号。

## 开发

```bash
pnpm install
pnpm run build      # lib/index.js（宿主）+ lib/client.js（浏览器）
pnpm test           # 类型检查、构建、发布要求核对、单测、冒烟
pnpm run watch      # 改动后自动重建
```

冒烟脚本不需要开界面就能打印提交时间线；OpenViking 没在跑时它会跳过实时数据部分
（`SMOKE_REQUIRE_SERVER=1` 可让跳过变成失败）。各部分的实现细节见源码注释。

版本号写在 `package.json`，每次发布在 git 里打 `vX.Y.Z` 标签；`0.x` 期间内部实现
仍可能调整。每个版本包含什么见 [CHANGELOG.md](CHANGELOG.md)，发版步骤和必须在界面里
过一遍的验收清单见 [RELEASING.md](RELEASING.md)。
