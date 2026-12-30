(function (global) {
  "use strict";

  const LitMTrans = global.LitMTrans = global.LitMTrans || {};

  // 发布新版本时保留历史条目，以便跨版本升级时合并展示。
  LitMTrans.StartupContent = Object.freeze({
    welcome: Object.freeze({
      title: "欢迎使用LitMTrans",
      paragraphs: Object.freeze([
        "LitMTrans是一个免费的开源项目；日常使用网页模式时，翻译和问答也免费。(取决于DeepSeek官方)",
        "LitMTrans支持使用MinerU或PaddleOCR解析文献。首次使用前，请在设置中选择解析服务，并配置对应的访问令牌。若选择本地解析，则无需配置访问令牌，但是部分功能会不支持，本地解析无法处理扫描件。",
        "程序内置DeepSeek网页模式，扫码登录后即可使用官方免费问答。若需要使用其他AI服务，可以切换到API模式；API模式需要自行配置API密钥，费用由用户自行承担，LitMTrans本身不收取任何费用。"
      ]),
      calloutTitle: "开始使用",
      calloutText: "先选择文献解析服务并配置访问令牌；默认网页模式无需配置AI服务的API密钥。"
    })
  });

  LitMTrans.ReleaseNotes = Object.freeze({
    "2.2.0": Object.freeze({
      title: "LitMTrans 2.2.0",
      entries: Object.freeze([
        Object.freeze({ title: "新增数据迁移功能", detail: "设置-存储数据管理-迁移插件数据，可将插件的所有数据迁移到更宽裕的磁盘；" }),
        "新增OpenAI与Anthropic官方API接口；",
        "优化大模型缓存命中策略；",
        "修复一些bug；"
      ])
    }),
    "2.1.11": Object.freeze({
      title: "LitMTrans 2.1.11",
      entries: Object.freeze([
        Object.freeze({ title: "批量翻译修复", detail: "修复批量翻译功能的一些bug；" }),
        Object.freeze({ title: "书页模式优化", detail: "优化专注阅读书页模式的清晰度和超链接功能；" })
      ])
    }),
    "2.1.10": Object.freeze({
      title: "LitMTrans 2.1.10",
      entries: Object.freeze([
        Object.freeze({ title: "批量翻译修复", detail: "修复了一些批量翻译功能的bug。" })
      ])
    }),
    "2.1.9": Object.freeze({
      title: "LitMTrans 2.1.9",
      entries: Object.freeze([
        Object.freeze({ title: "新增本地解析功能", detail: "可本地解析常规PDF文献，暂不支持扫描件，扫描件依然需要联网解析服务，本地解析无法识别公式，因此该模式不提供公式的tex代码；" }),
        Object.freeze({ title: "新增3D书页专注阅读模式", detail: "在专注阅读中提供拟真纸质书双页阅读体验，支持双语对照与单语翻页、右键/快捷键翻页、护眼与暗色主题适配及同句双向高亮；" }),
        Object.freeze({ title: "新增同句高亮功能", detail: "排版模式与书页模式点击原文或译文语句，同步自动高亮对应的另一侧语句，方便对照阅读；" }),
        Object.freeze({ title: "新增右键批量翻译功能", detail: "支持在Zotero文献列表多选条目或右键分类一键批量翻译，后台静默挂载译文与对照双PDF；" }),
        Object.freeze({ title: "译文PDF超链接与导图体验优化", detail: "使挂载的译文PDF具备超链接；思维导图与流程图节点接入KaTeX公式渲染并优化自由缩放居中，同时提升排版译文整洁度；" }),
        Object.freeze({ title: "适配Zotero11", detail: "兼容Zotero11阅读器与工作台运行环境。" })
      ])
    }),
    "2.1.8": Object.freeze({
      title: "LitMTrans 2.1.8",
      entries: Object.freeze([
        Object.freeze({ title: "排版与 PDF 导出修复", detail: "修复排版翻译完成后触发二次重渲染导致挂载 PDF 生成冲突及失败锁死的问题。" })
      ])
    }),
    "2.1.7": Object.freeze({
      title: "LitMTrans 2.1.7",
      entries: Object.freeze([
        Object.freeze({ title: "工作台兼容性修复", detail: "修复部分 Zotero 环境下初始化访问本地存储报错的问题；" }),
        Object.freeze({ title: "网页翻译稳定性优化", detail: "优化 DeepSeek 网页端长文本轮询与内存占用，并在首轮截断抢救后自动补全末尾图片与表格译文。" })
      ])
    }),
    "2.1.6": Object.freeze({
      title: "LitMTrans 2.1.6",
      entries: Object.freeze([
        Object.freeze({ title: "翻译论文图片", detail: "新增排版模式的图片翻译功能，在mineru解析状态下使用本地模型解析图片，paddle解析状态下使用在线解析服务解析图片，该功能会延长解析所需的时间，因此由用户按需勾选；" }),
        Object.freeze({ title: "悬浮显示引用图表", detail: "鼠标悬停将超链接表和图悬浮显示；" }),
        Object.freeze({ title: "表格对照", detail: "添加译文表格和原文表格对照按钮；" }),
        Object.freeze({ title: "排版优化", detail: "对部分扫描类型的文献进行了一些排版规则修复和优化；" })
      ])
    }),
    "2.1.5": Object.freeze({
      title: "LitMTrans 2.1.5",
      entries: Object.freeze([
        "修复挂载的对照版PDF滚动卡顿的问题。"
      ])
    }),
    "2.1.4": Object.freeze({
      title: "LitMTrans 2.1.4",
      entries: Object.freeze([
        "新增PaddleOCR文献解析，可作为Mineru的备选项；",
        "新增表格翻译功能，默认自动翻译表格；",
        "优化排版的行间距与非译文图像元素的美观性；",
        "一些BUG修复和兼容性处理。"
      ])
    }),
    "2.1.3": Object.freeze({
      title: "LitMTrans 2.1.3",
      entries: Object.freeze([
        "修复夜间模式的一些问题"
      ])
    }),
    "2.1.2": Object.freeze({
      title: "LitMTrans 2.1.2",
      entries: Object.freeze([
        "优化左栏空白，正文偏右的文献类型的排版策略；",
        "优化文献角标超链接显示；",
        "增加夜间模式适配；",
        "修复思维导图节点过多显示失败的问题和svg导出的Mac平台兼容性问题；",
        "MCP端口变更加固；"
      ])
    }),
    "2.1.1": Object.freeze({
      title: "LitMTrans 2.1.1",
      entries: Object.freeze([
        Object.freeze({ title: "排版译文", detail: "补回原文页眉、页脚和页码；调整字号后保持排版结果与字号控制一致。" }),
        Object.freeze({ title: "翻译模式", detail: "修复 Edge 本地翻译、联网免费机翻的模式选择；网页模式与其他翻译方式的任务和设置互不串用。" }),
        Object.freeze({ title: "AI 助手连接", detail: "连接配置中的 MCP 服务名称改为 zotero-litmtrans，便于识别；修正相关连接说明。" }),
        Object.freeze({ title: "版本说明", detail: "跳过多个版本升级时，按版本展示尚未看过的更新内容。" })
      ])
    }),
    "2.1.0": Object.freeze({
      title: "LitMTrans 2.1.0",
      entries: Object.freeze([
        Object.freeze({
          title: "AI助手连接（MCP服务）",
          detail: "支持ClaudeCode、Cursor、Codex、Trae、Workbuddy等AI客户端直接连接Zotero；可自动多源检索论文、查找并下载PDF，整理文献综述与原文证据链。"
        }),
        Object.freeze({
          title: "DeepSeek官方网页模式",
          detail: "内置官方网页端，扫码登录后即可免费进行全文翻译和文献对话，无需API；支持将全文正文或页面高清截图一键发给AI。"
        }),
        Object.freeze({
          title: "知网CAJ格式文献支持",
          detail: "内置本地WebAssembly转换，双击即可将.caj、.kdh等知网格式转为标准PDF进行解析和排版翻译（部分C8格式不支持）。"
        }),
        Object.freeze({
          title: "插件存储与数据管理",
          detail: "新增可视化存储面板，可清晰查看缓存占用，支持一键清理已删除文献的遗留数据、清空临时切图，并可双击进入本地文件目录。"
        }),
        Object.freeze({
          title: "常用提示词面板",
          detail: "工具栏新增提示词库，支持保存、编辑常用提示词，一键复制或填入对话框。"
        }),
        Object.freeze({
          title: "公式与排版优化",
          detail: "修复了部分文献公式偏小、右侧序号错位的问题；加固了排版翻译约束，避免段落语句跨块搬运；修复中译英重译问题。"
        }),
        Object.freeze({
          title: "思维导图持久化",
          detail: "生成的思维导图和流程图自动保存在本地；扩展支持从普通Markdown标题大纲中直接渲染图表。"
        }),
        Object.freeze({
          title: "导出功能完善",
          detail: "新增“导出排版原文为PDF”，导出的PDF会自动挂载回当前条目；支持完整导出带图Markdown及独立表格。"
        }),
        Object.freeze({
          title: "国内加速更新通道",
          detail: "集成Gitee与国内加速镜像，解决GitHub更新下载缓慢的问题，并增加安装包防篡改校验与新手使用引导。"
        })
      ])
    }),
    "2.0.0": Object.freeze({
      title: "LitMTrans 2.0.0",
      entries: Object.freeze([
        "新增流式阅读与保留页面结构的排版阅读。",
        "支持MinerU文献结构化解析、全文翻译、文献问答，以及要点提炼、思维导图和研究流程图。",
        "内置DeepSeek官方网页模式，也支持自行配置其他AI服务的API模式。",
        "新增首次使用指南，并在工作台内说明MinerU令牌、网页模式和API模式的配置方式。",
        "版本说明内置在安装包中，升级后即使没有网络也可以查看本次更新内容。"
      ])
    })
  });
})(this);
