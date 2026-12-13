# TTS Reader — Obsidian 朗读插件

把 Obsidian 笔记里的文字转成语音朗读出来，专为**安卓手机**做了适配：

- 悬浮播放条（播放 / 暂停 / 上一段 / 下一段 / 倍速 / 停止），适合单手操作
- 自动清洗 Markdown：跳过 frontmatter、代码块、图片、链接语法、标签，按句子切分
- 断点续读：同一篇笔记下次打开时从上次停下的位置继续
- 三种语音引擎 + 一个"自定义接口"引擎：安卓没有系统语音也能用
- 支持朗读整篇笔记、选中文字，或在文件列表长按某篇笔记直接朗读

> 不想自己编译？直接到 [Releases](https://github.com/binetzhang/obsidian-tts-reader/releases/latest) 下载现成的 `tts-reader-1.0.0.zip`。

## 语音引擎

| 引擎 | 是否需要网络 | 是否需要 Key | 说明 |
| --- | --- | --- | --- |
| 在线语音（免密钥） | 是 | 否 | 默认给安卓使用。百度 / 有道公开接口，插件用 Obsidian 原生请求取回 mp3（带正确 Referer、绕开 CORS）再播放 |
| 系统语音（Web Speech） | 否 | 否 | 桌面端一般可用；部分安卓 WebView 没有实现 TTS，会没声音 |
| OpenAI 兼容接口 | 是 | 通常需要 | 调用 `POST /v1/audio/speech`，音色固定、长文更稳定 |
| 自定义接口 | 是 | 看你接的服务 | 任意能返回音频的 GET / POST 接口，可配请求头、语速/音色参数 |

> 为什么默认不是“系统语音”？Obsidian 安卓版运行在系统 WebView 里，WebView 通常没有实现 `speechSynthesis`，所以直接调用系统语音往往静默失败。插件里保留了这个引擎，桌面端可以正常用。

## 安装到 Obsidian

### 方式一：直接下载编译好的文件（推荐安卓用）

1. 打开 [Releases 页面](https://github.com/binetzhang/obsidian-tts-reader/releases/latest)，下载 `tts-reader-1.0.0.zip`（或单独下载 `main.js`、`manifest.json`、`styles.css` 三个附件）。
2. 在库里创建目录：`<你的库>/.obsidian/plugins/tts-reader/`
3. 把下面三个文件放进该目录（用 zip 的话解压后直接放）：
   - `main.js`
   - `manifest.json`
   - `styles.css`
4. 重启 Obsidian（或重新打开库）。
5. 设置 → 第三方插件 → 关闭“安全模式” → 找到 **TTS Reader** → 启用。

安卓上的库目录示例：

```
/storage/emulated/0/Documents/我的库/.obsidian/plugins/tts-reader/
```

如果库放在 Synology Drive、坚果云等同步目录里，也可以先在电脑上放好再同步到手机。

> 本仓库只提交源码，`main.js` 属于构建产物（已写入 `.gitignore`），所以请从 Releases 获取，而不是直接 clone 仓库。

### 方式二：从源码构建

```bash
npm install
npm run build      # 类型检查 + 打包 main.js
```

然后把 `main.js`、`manifest.json`、`styles.css` 复制到插件目录。

开发时可以用 `npm run dev` 监听文件变化。

## 使用

- 左侧栏的喇叭图标：朗读当前笔记（自动续读）
- 命令面板：
  - `朗读当前笔记（自动续读）`
  - `朗读当前笔记（从头开始）`
  - `朗读选中文本`
  - `暂停 / 继续朗读`
  - `停止朗读`
  - `朗读：上一段` / `朗读：下一段`
  - `朗读：切换语速`
- 文件列表：右键（手机长按）笔记 → `朗读此笔记`
- 编辑器：选中文字后长按 → `朗读选中文本`

播放条上：

- 中间圆按钮：播放 / 暂停
- 左右箭头：上一段 / 下一段
- `1x`：循环切换 0.75 / 1 / 1.25 / 1.5 / 1.75 / 2 倍速
- 方块：停止并关闭

## 设置

### 引擎与声音

- **语音引擎**：在线语音 / 系统语音 / OpenAI 兼容接口 / 自定义接口
- **语音来源**（在线语音）：百度（推荐）或有道（备用）
- **语音**（系统语音）：选择系统里的声音，留空为自动
- **语言**（系统语音）：默认 `zh-CN`

### 播放

- **语速**：0.5 ~ 2 倍
- **音调**：仅系统语音有效
- **音量**
- **断点续读**：默认开启
- **每段字数**：`0` 为自动。在线语音约 140 字/段，OpenAI 约 900 字/段；调小可以更快开始、更细地定位

### 文本处理

- 跳过 frontmatter / 代码块 / 数学公式 / 网址
- 是否朗读标题

## OpenAI 兼容接口

填写 **接口地址**、**API Key**、**模型**、**音色**、**音频格式**，然后点“测试”合成一句测试语音。

常见的 `baseUrl`：

- OpenAI：`https://api.openai.com/v1`（模型 `tts-1` / `tts-1-hd` / `gpt-4o-mini-tts`）
- SiliconFlow：`https://api.siliconflow.cn/v1`（模型与音色见其文档）
- 本地 Kokoro-FastAPI：`http://127.0.0.1:8880/v1`（模型与音色见其文档）

插件会自动在 `baseUrl` 后面补 `/audio/speech`；如果你填的已经是完整地址（以 `/audio/speech` 结尾），则原样使用。

注意：

- 本地服务需要允许跨域（CORS），否则浏览器会拦截请求。不过插件使用的是 Obsidian 的原生 `requestUrl`，多数情况下不会受 CORS 限制。
- 手机上的 `127.0.0.1` 指手机自己，不是电脑；要访问电脑上的服务请用局域网 IP。

## 自定义接口

当你有一个现成的 TTS 服务（自建的、公司内网的、或某个有 API Key 的第三方服务），可以用“自定义接口”引擎把它接进来，不用改插件。

两种接法：

- **GET 式**：接口地址里用 `{text}` 占位放文本，例如
  `https://my-tts.example.com/say?text={text}&voice=zh-CN`
  插件会把 `{text}` 替换成当前段落（已 URL 编码）。
- **POST 式（OpenAI 兼容）**：接口地址填完整的 `/audio/speech`，POST 文本字段名留空，插件按 OpenAI 格式发 JSON。

可配置项：

- **接口地址**：支持 `{text}` 占位；POST 时也可填完整 OpenAI 兼容地址。
- **请求方式**：GET / POST。
- **POST 文本字段名**：POST 时把文本放这个字段（如 `text` / `input` / `content`）；留空按 OpenAI 格式。
- **附加参数**：`&` 连接的固定 query 参数，例如 `voice=zh-CN&eng=1`。
- **语速参数名**：如 `speed`，插件会把当前语速值带上。
- **音色参数名**：把当前音色值带上；需要固定音色请用“附加参数”。
- **请求头**：每行 `名称: 值`，例如 `Authorization: Bearer xxx`。
- **音频格式**：服务返回的类型，留空则用响应的 Content-Type。

填好后点“测试”确认能返回音频。

## 安卓提示

1. 如果用的是“系统语音”：先在系统 `设置 → 辅助功能 → 文字转语音` 里安装并选中中文语音（Google 语音服务、讯飞语记、手机自带 TTS 等）。但即使装了，Obsidian 的 WebView 仍可能不支持，没声音就换“在线语音”或“自定义接口”。
2. 在线语音走的是第三方公开接口，**可能限流或随时失效**，仅供个人自用，请勿用于商业用途。接口目前按“中文 / 英文”自动选择发音，其他语言的支持有限；不行就换“自定义接口”或 OpenAI 兼容接口。
3. 播放时请确认手机媒体音量，而不是铃声音量。
4. 息屏后部分系统会暂停 WebView 的播放，保持 Obsidian 在前台或关闭电池优化可以缓解。

### 关于 vivo / 安卓系统自带 TTS

Obsidian 安卓版运行在系统 WebView 里，网页代码**调用不到系统层的 `TextToSpeech` 服务**（那是只有原生 App 才能用的 Android SDK 能力，Obsidian 插件没有暴露这个接口）。所以“系统语音”在安卓上往往没声音，这是 WebView 的限制，不是插件问题。

如果你就是想用手机自带/已装的 TTS 引擎：直接用它自带的朗读入口最省事——在系统里把文字复制出来，或选中文字后用它自带的“朗读”功能。插件里想要稳定出声，建议用“在线语音”或接一个你满意的“自定义接口”。

## 已知限制

- 没有锁屏 / 通知栏媒体控制（WebView 音频无法接入系统媒体会话）。
- 阅读视图下朗读的仍是 Markdown 源码清洗后的文本，不会读到渲染出来的嵌入内容（比如 Base、Dataview 的查询结果）。
- 免费在线接口不是官方 API，稳定性无法保证。

## 项目结构

```
src/
  main.ts              插件入口、命令、菜单、设置存取
  settings.ts          设置数据结构与设置页
  text.ts              Markdown 清洗、切句、分段
  player.ts            播放调度、悬浮播放条、断点续读
  engines/
    base.ts            引擎接口与公共工具
    webspeech.ts       系统语音（Web Speech API）
    free.ts            免密钥在线语音（百度 / 有道）
    openai.ts          OpenAI 兼容 /audio/speech
    custom.ts          自定义任意 HTTP TTS 接口
styles.css             播放条样式（含移动端适配）
manifest.json          插件清单
```

## 开发

```bash
npm install
npm run dev       # esbuild watch
npm run build     # tsc 类型检查 + 生产构建
npm run typecheck # 只做类型检查
```

构建产物是根目录的 `main.js`，配合 `manifest.json`、`styles.css` 就是一个完整插件。

## License

MIT
