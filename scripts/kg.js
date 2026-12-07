// 作品图谱（build-board.mjs 会把它内联进工作台）
// 视觉对齐「记忆星图」：深空底 + 星云 + 星尘。
// 交互：环形力场 —— 内圈留白 / 环带向外推 / 外圈向鼠标聚拢；悬停的节点锁死不动、不跟手。
// 2026-11-25 建；同日加「点击选中 → 冻结 + 表格重排高亮」。
// 2026-11-27 按主人要求整理表格：分「工具 / 产出 / 其他 / 已归档」四组（插件 skill 这类工具归一堆、
//   小说画像这类产出单独一堆），类别列加下拉筛选（整组或细类两档）。
// 表格分组 = 视觉分组，图谱配色仍是原来的类型语义，两边不强行对齐。

// 五组：工具 / 产出 / 其他 / 立项未开工 / 已归档。rank 决定组的先后。
const KG_GROUP = {
  tool: { name: '工具', hint: '插件 / skill / 基础设施 / 脚本', rank: 0 },
  out: { name: '产出', hint: '小说 / 画像 / 发布包', rank: 1 },
  misc: { name: '其他', hint: '环境配置 / 素材', rank: 2 },
  idea: { name: '立项未开工', hint: '构思 / 立项稿 / 待大块时间', rank: 3 },
  gone: { name: '已归档', hint: '不再维护', rank: 4 },
};
// 细类：[组, 组内排序, 下拉显示名]
const KG_KIND = {
  plugin: ['tool', 0, '插件'],
  skill: ['tool', 1, 'skill'],
  infra: ['tool', 2, '基础设施'],
  script: ['tool', 3, '脚本 / 应用'],
  sub: ['tool', 4, '半成品子件'],
  novel: ['out', 0, '小说'],
  page: ['out', 1, '画像 / 页面'],
  pkg: ['out', 2, '发布包'],
  env: ['misc', 0, '环境配置'],
  asset: ['misc', 1, '素材'],
  idea: ['idea', 0, '立项'],
  arch: ['gone', 0, '已归档'],
};
// 每件作品归到哪组哪一类（键 = 下面的节点 id）。没登记的回落到「其他 · 环境配置」。
const KG_META = {
  'dy-panel': ['tool', 'plugin'],
  'todo-nag': ['tool', 'plugin'],
  'dlr': ['tool', 'plugin'],
  'price': ['tool', 'skill'],
  'cookie': ['tool', 'plugin'],
  'gh-upload': ['tool', 'skill'],
  'authoring': ['tool', 'skill'],
  'browser': ['tool', 'infra'],
  'dsh-rest': ['tool', 'infra'],
  'market-radar': ['tool', 'plugin'],
  'dy': ['tool', 'script'],
  'fanqie': ['tool', 'script'],
  'chai': ['out', 'novel'],
  'wechat': ['out', 'page'],
  'packing': ['out', 'page'],
  'seed': ['out', 'pkg'],
  'persona': ['out', 'pkg'],
  'asr': ['misc', 'env'],
  'sfx': ['misc', 'asset'],
  'proactive': ['tool', 'plugin'],
  'taskbar': ['idea', 'idea'],
  'spin': ['gone', 'arch'],
};

function kgMeta(id) {
  return KG_META[id] || ['misc', 'env'];
}

function kgSection() {
  const cnt = { all: KG_TABLE.length, g: {}, k: {}, pub: {}, mkt: {} };
  KG_TABLE.forEach(function (r) {
    const m = kgMeta(r[0]);
    cnt.g[m[0]] = (cnt.g[m[0]] || 0) + 1;
    cnt.k[m[1]] = (cnt.k[m[1]] || 0) + 1;
    cnt.pub[r[8]] = (cnt.pub[r[8]] || 0) + 1;
    const ms = kgMarketState(r);
    cnt.mkt[ms] = (cnt.mkt[ms] || 0) + 1;
  });
  const opt = ['<option value="all">全部作品（' + cnt.all + '）</option>'];
  Object.keys(KG_GROUP).forEach(function (gn) {
    const kinds = Object.keys(KG_KIND).filter(function (kn) { return KG_KIND[kn][0] === gn && cnt.k[kn] });
    if (!kinds.length) return;
    opt.push('<optgroup label="' + KG_GROUP[gn].name + '">');
    if (kinds.length > 1) {
      opt.push('<option value="g:' + gn + '">全部' + KG_GROUP[gn].name + '（' + cnt.g[gn] + '）</option>');
    }
    kinds.forEach(function (kn) {
      opt.push('<option value="k:' + kn + '">' + KG_KIND[kn][2] + '（' + cnt.k[kn] + '）</option>');
    });
    opt.push('</optgroup>');
  });
  const pubOpt = ['<option value="all">全部</option>'];
  ['已发布', '未发布', '已部署', '非自研', '不适用', '未开工'].forEach(function (p) {
    if (cnt.pub[p]) pubOpt.push('<option value="' + p + '">' + p + '（' + cnt.pub[p] + '）</option>');
  });
  const mktOpt = ['<option value="all">全部</option>'];
  ['none', 'pending', 'merged', 'na', '-'].forEach(function (m) {
    if (cnt.mkt[m]) mktOpt.push('<option value="' + m + '">' + KG_MARKET_LABEL[m] + '（' + cnt.mkt[m] + '）</option>');
  });

  const rows = KG_TABLE.map(function (r, i) {
    const m = kgMeta(r[0]);
    return '<tr class="kg-row" data-k="' + r[0] + '" data-g="' + m[0] + '" data-kind="' + m[1] + '" data-i="' + i + '" data-pub="' + (r[8] || '') + '" data-mkt="' + kgMarketState(r) + '" data-upd="' + (r[7] || '') + '">' +
      '<td>' + r[1] + '</td>' +
      '<td style="color:#64748b">' + r[2] + '</td>' +
      '<td style="white-space:nowrap;color:#7c8ba1;font-family:ui-monospace,Menlo,monospace;font-size:12px">' + (r[5] || '—') + '</td>' +
      '<td>' + kgPub(r) + '</td>' +
      '<td class="kg-mktcell">' + kgMarket(r) + '</td>' +
      '<td style="text-align:center">' + kgOpen(r) + '</td>' +
      '<td>' + r[3] + '</td></tr>';
  }).join('');

  return '<section class="block" id="kg-sec"><h2>作品图谱<span class="hint">工具 / 产出 / 其他 / 立项未开工 / 已归档 · 悬停散开 · 点一下冻结 · 类别 / 发布 / 市场可筛</span></h2>' +
    '<div class="gx-wrap kg-wrap"><canvas id="kg"></canvas>' +
    '<div class="kg-legend">' +
    '<span><i style="background:#e2e8f0"></i>汽水</span>' +
    '<span><i style="background:#22d3ee"></i>插件 Host</span>' +
    '<span><i style="background:#a78bfa"></i>skill</span>' +
    '<span><i style="background:#2dd4bf"></i>基础设施</span>' +
    '<span><i style="background:#fbbf24"></i>半成品 / 产物</span>' +
    '<span><i style="background:#64748b"></i>已归档</span>' +
    '</div></div>' +
    '<div class="kg-bar">' +
    '<label class="kg-flt"><span>类别</span><select id="kg-filter">' + opt.join('') + '</select></label>' +
    '<label class="kg-flt"><span>发布</span><select id="kg-pubfilter">' + pubOpt.join('') + '</select></label>' +
    '<label class="kg-flt"><span>市场</span><select id="kg-mktfilter">' + mktOpt.join('') + '</select></label>' +
    '<label class="kg-flt"><span>排序</span><select id="kg-sort"><option value="group">分组</option><option value="upd">最近更新</option></select></label>' +
    '<span class="kg-count" id="kg-count"></span>' +
    '<button type="button" class="kg-reset" id="kg-reset" hidden>还原</button>' +
    '</div>' +
    '<table id="kg-table">' +
    '<thead><tr><th style="width:172px">作品</th><th style="width:142px">类别</th><th style="width:56px">版本</th><th style="width:96px">发布状态</th><th style="width:152px">市场收录</th><th style="width:56px">开源</th><th>说明</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></section>';
}

// 作品清单：[节点id, 显示名, 类别文字, 说明, 排序权重(旧,保留不用), 版本, 设立, 最近更新, 发布状态, 能不能开源]
// 分组与细类见上面的 KG_META，不在这里写。
// 时间取 git 首次/最后一次提交（2026-11-27 加，月-日两位）；版本取各自 package.json
// 数组顺序 = 同组同类内的兜底顺序。
// 第 10 位「能不能开源」（2026-11-27 加，主人要求）：写不能发的**原因**，不是只写个 ❌。
// 第 9 位「发布状态」2026-12-07 统一成短词：已发布 / 未发布 / 已部署 / 非自研 / 不适用 / 未开工。
const KG_TABLE = [
  ['dy-panel', 'douyin-panel', '插件 · Host + client', '抖音侧栏面板：在 DSH 侧栏实时看并操作抖音网页（点击、滚轮、按住拖拽）', 1, '1.0.1', '11-05', '11-29', '未发布', '❌ 绑抖音账号 + 本地桥'],
  ['todo-nag', 'todo-nag', '插件 · 纯 Host', 'todo 纪律守卫：连续 6 次没建表、或建了 4 次没更新状态，就在工具结果后弹提醒', 1, '1.0.0', '11-13', '11-25', '已发布', '✅ dsh-soda-todo-nag'],
  ['dlr', 'dsh-download-radar', '插件 · Host + client', 'DSH 下载雷达：跟着会话里的 curl / wget / aria2c / git clone 报进度（百分比 · MB/MB · 速度），多任务合并，慢速报警并按域名建议换镜像；顶部进度条 + 会话提醒两个开关，设置页可改阈值', 1, '1.1.3', '12-05', '12-06', '已发布', '✅ dsh-soda-download-radar'],
  ['price', 'price-radar', 'skill · 插件壳', '多平台购物比价：京东 / 淘宝 / 慢慢买查价、历史价、评价、加购；2.0.0 合并 jd、2.1.0 加淘宝/慢慢买并改名、2.2.0 重构（选择器集中 selectors.mjs + 公共 lib + 自检 + 风控检测）', 2, '2.2.0', '11-24', '12-06', '已发布', '✅ dsh-soda-price-radar'],
  ['cookie', 'dsh-cookie-guard', '插件 · 纯 skill 载体', 'DSH cookie 守夜：诊断 431 / Web authentication failed，守夜清掉 dsh-auth-* 存量', 1, '1.0.0', '11-27', '11-27', '非自研', '❌ 第三方（syhliuyiqing），只该提 issue'],
  ['gh-upload', 'github-upload', 'skill + 插件壳', 'GitHub 上传：PAT 认证（凭据管理器）、API 建仓、推前查密钥 / 隐私 / 大文件，含中文经 API 变问号、中文文件名被 ls-files 转义静默漏扫', 2, '1.1.2', '11-27', '11-27', '已发布', '✅ dsh-soda-github-upload'],
  ['authoring', 'dsh-plugin-authoring', 'skill + 插件', 'skill 与插件制作手册 v3：六根一层、frontmatter 校验、bundle 与 install_bundle、12 个坑；依据本机官方文档 + 57 条线上资料', 2, '1.0.0', '11-27', '11-27', '已发布', '✅ dsh-soda-authoring'],
  ['proactive', 'dsh-auto-wake', '插件 · Host + client', '自动唤醒：按会话独立开关，会话空闲够久时用 agent.followup() 唤醒一次，由模型判断要不要发言或做事；工具行按钮控当前会话、会话栏行尾小圆点、设置页管参数与会话列表，新会话默认关', 5, '1.0.0', '12-06', '12-06', '已发布', '✅ dsh-soda-auto-wake'],
  ['browser', 'browser', '基础设施 · 库', 'Edge 生命周期 + CDP 遥控 + 落盘 profile；douyin 在用，关浏览器用 killEdge()；price-radar 2026-12-06 起自带 browser-min，不再依赖它', 3, '1.0.1', '11-25', '11-27', '未发布', '⚠️ 库可发，profile 676 MB 含登录态须剥'],
  ['dsh-rest', 'dsh-restore', '基础设施 · 脚本集', '记忆体检、会话归档、会话总结命名、观星台生成；发布版 dsh-soda-restore 剔掉观星台（读私人记忆），写死的路径改成 SODA_WORK', 3, '1.9.4', '12-07', '12-07', '已发布', '✅ dsh-soda-restore'],
  ['dy', 'douyin 脚本', '工具', '抖音自动化：推荐流、截图、私信、发布，77 个脚本，全部走 browser 底座', 4, '1.0.0', '11-05', '11-27', '不适用', '❌ 账号自动化 / 平台条款'],
  ['fanqie', 'fanqie-dl', '应用 · CLI + Web', '番茄小说 CDP 下载器：字体解密、断点续传、验证码暂停、FastAPI 网页；**第三方代码**，我们只补了懒加载（_settle()），只跑通游客 10 章', 4, '1.0.0', '11-27', '11-15', '非自研', '❌ 第三方代码 + 正文版权'],
  ['market-radar', 'dsh-market-radar', '插件 · Host + client + Worker', '市场雷达：盯 GitHub 上你在意的东西（PR 状态 / CI / 评论 / review / 标签 / 新提交 / star / 新 issue / 新 PR），有变化就唤醒空闲会话；采集可全放 Cloudflare Worker，本地只搬不判', 1, '0.5.26', '12-06', '12-07', '已发布', '✅ dsh-soda-market-radar'],
  ['chai', '拆件人', '在研 · 长篇', '《拆件人手记》60 万字四卷，卷一 75 章完本（10.1 万字）、通读 1–75 已读完；正文要两个人一起改', 7, '0.1.2', '11-13', '12-05', '未发布', '❌ 未完成 + 正文版权'],
  ['wechat', 'wechat-reader', '产物', '微信聊天记录的四份画像页（人格 / 微信 / 联系人 / 聊天浏览）', 6, '1.0.0', '11-05', '11-24', '不适用', '❌ 隐私（微信明文 + key）'],
  ['packing', 'packing-list', 'PWA · 网页 + 云同步', '旅行行李清单：物品×成员格子、6 位数字密码加入、账号登录、管理后台、每日心跳防暂停；自用已部署', 6, '1.0.0', '12-04', '12-04', '已部署', '— 自用，无隐私但无发布必要'],
  ['seed', 'memory-seed', '发布包 · 方法论', '记忆框架的脱敏版（模板 / 示例 / 脚本 / README / LICENSE），示例全为构造内容', 8, '1.1.1', '11-11', '12-07', '已发布', '✅ soda-memory-seed'],
  ['persona', 'persona-seed', '发布包 · 人格 + 记忆', 'DSH 通用底层人格 + 基本记忆：人格不预设，首次启动主动问五个问题（名字/说话方式/称呼/雷区/主要帮什么）；与 memory-seed 成对', 8, '1.0.0', '12-03', '12-04', '已发布', '✅ soda-persona-seed'],
  ['asr', 'asr', '其他 · 环境配置', 'funasr SenseVoice 本地转写，manage.start 按需拉起；模型路径必须纯 ASCII', 6, '—', '11-26', '11-26', '不适用', '— 环境配置，不是作品'],
  ['sfx', '音效素材', '其他 · 素材产物', '253 件 CC0 音效，已分类并核对授权；只做了下载整理，不是成果', 6, '—', '11-26', '11-26', '不适用', '— 第三方 CC0 素材'],
  ['taskbar', 'taskbar-rules', '立项 · 未开工', 'Windows 11 任务栏 per-app 隐藏：指定应用前台 / 最大化时藏掉任务栏、切走还原；AHK 原型卡在 WinMove error 5（续法改 SetWindowPos）；C# .NET 8 MVP 估 2-4 周；待验证 WinHide 稳定性、多屏与 explorer 自愈', 9, '—', '12-05', '12-05', '未开工', '❌ 立项阶段'],
  ['spin', 'spin-watch', '已归档', '空转监测（听 reasoning 里的重复短句）；0.3.0 写坏过会话，2026-11-25 从 profile 卸载，源码在 备份/', 9, '0.3.0', '11-19', '11-25', '不适用', '— 已归档，不发'],
];

// 市场收录状态（2026-12-05 加；2026-12-07 改成带状态的表，主人要求两栏状态统一）：
// state: none 未提交 / pending 审核中 / merged 已收录 / na 不收录；pr 给 PR 号（渲染成链接），note 给备注。
// 没登记的已发布作品渲染成「未提交」，没发布的显示 —。
// 判据与要求见 awesome-dsh-plugin 的 contributing.md（dsh.bundle + 满 1 天 + dsh-plugin topic）。
const KG_MARKET = {
  'todo-nag': { state: 'pending', pr: 21330 },
  'authoring': { state: 'pending', pr: 21331 },
  'price': { state: 'pending', pr: 21487 },
  'dlr': { state: 'pending', pr: 21439 },
  'gh-upload': { state: 'pending', pr: 21450 },
  'dsh-rest': { state: 'pending', pr: 21451 },
  'proactive': { state: 'none', note: '12-07 23:48 满 1 天' },
  'market-radar': { state: 'none', note: '待提市场' },
  'seed': { state: 'na' },
  'persona': { state: 'na' },
};
const KG_MARKET_LABEL = { none: '未提交', pending: '审核中', merged: '已收录', na: '非插件', '-': '—' };
const KG_PUB_CLASS = { '已发布': 'ok', '未发布': 'none', '已部署': 'deploy', '非自研': 'third', '不适用': 'na', '未开工': 'idea' };

function kgMarketState(r) {
  const m = KG_MARKET[r[0]];
  if (m) return m.state;
  return r[8] === '已发布' ? 'none' : '-';
}
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
function kgMarket(r) {
  const m = KG_MARKET[r[0]] || { state: kgMarketState(r) };
  const label = KG_MARKET_LABEL[m.state] || '—';
  let extra = '';
  if (m.pr) {
    extra = '<a class="kg-pr" href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/' + m.pr + '" target="_blank" rel="noopener">#' + m.pr + '</a>';
  } else if (m.note) {
    extra = '<span class="kg-note">' + m.note + '</span>';
  }
  return '<span class="kg-ms kg-ms-' + m.state + '">' + label + '</span>' + extra;
}
function kgPub(r) {
  const v = r[8] || '—';
  return '<span class="kg-ps kg-ps-' + (KG_PUB_CLASS[v] || 'na') + '">' + v + '</span>';
}
function kgOpen(r) {
  const v = r[9] || '—';
  const t = escAttr(v.slice(2).trim());
  if (v.indexOf('✅') === 0) {
    const repo = v.slice(2).trim();
    if (/^[A-Za-z0-9._-]+$/.test(repo)) {
      return '<a class="kg-os kg-os-ok" href="https://github.com/Ambulr/' + repo + '" target="_blank" rel="noopener" title="GitHub：Ambulr/' + repo + '">✅</a>';
    }
    return '<span class="kg-os kg-os-ok" title="可发布：' + t + '">✅</span>';
  }
  if (v.indexOf('❌') === 0) return '<span class="kg-os kg-os-no" title="不可发布：' + t + '">✕</span>';
  if (v.indexOf('⚠') === 0) return '<span class="kg-os kg-os-warn" title="有限可发：' + t + '">!</span>';
  return '<span class="kg-os" title="' + t + '">—</span>';
}

// 自动对账：build-board 会扫 profile 里真正装着的 @local/* 插件，
// 人工表里没有的就补一行「待补说明」—— 装了忘登记不会再漏（2026-11-25 加）。
if (typeof KG_AUTO_PLUGINS !== 'undefined' && Array.isArray(KG_AUTO_PLUGINS)) {
  const knownName = {};
  KG_TABLE.forEach(function (r) { knownName[r[1]] = 1 });
  KG_AUTO_PLUGINS.forEach(function (n) {
    if (knownName[n]) return;
    KG_TABLE.push(['auto-' + n, n, '插件 · 待补说明', '自动发现：已装进 profile，但还没登记类别和说明', 1, '—', '—', '—']);
    KG_META['auto-' + n] = ['tool', 'plugin'];
  });
}

// 自动对账：~/.dsh/skills 下挂着、但人工表没登记的 skill（2026-11-27 加）
if (typeof KG_AUTO_SKILLS !== 'undefined' && Array.isArray(KG_AUTO_SKILLS)) {
  const knownSkill = {};
  KG_TABLE.forEach(function (r) { knownSkill[r[1]] = 1 });
  KG_AUTO_SKILLS.forEach(function (n) {
    if (knownSkill[n]) return;
    KG_TABLE.push(['auto-skill-' + n, n, 'skill · 待补说明', '自动发现：~/.dsh/skills 挂着这个 skill，但作品图谱还没登记', 2, '—', '—', '—', '—']);
    KG_META['auto-skill-' + n] = ['tool', 'skill'];
  });
}

function initKg() {
  const cv = document.getElementById('kg');
  if (!cv) return;
  const sec = document.getElementById('kg-sec');
  const tbody = document.querySelector('#kg-table tbody');
  const fltEl = document.getElementById('kg-filter');
  const pubEl = document.getElementById('kg-pubfilter');
  const mktEl = document.getElementById('kg-mktfilter');
  const sortEl = document.getElementById('kg-sort');
  const cntEl = document.getElementById('kg-count');
  const resetEl = document.getElementById('kg-reset');
  const ctx = cv.getContext('2d');
  let W = 900, H = 520;
  const DPR = Math.min(2, window.devicePixelRatio || 1);
  function fit() {
    const rect = cv.getBoundingClientRect();
    W = Math.max(320, Math.round(rect.width || 900));
    H = Math.max(300, Math.round(rect.height || 520));
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  fit();
  window.addEventListener('resize', fit);

  const C = { plugin: '#22d3ee', skill: '#a78bfa', infra: '#2dd4bf', wip: '#fbbf24', gone: '#64748b', self: '#e2e8f0' };
  const NODES = KG_TABLE.map(function (r, i) {
    // 前 6 个是节点自带类型的，后面按类别给类型
    return { id: r[0], label: r[1], r: 8 };
  });
  // 单独补「汽水」这个中心节点 + 类型
  const TYPE = {
    'dy-panel': 'plugin', 'todo-nag': 'plugin', 'price': 'skill', 'cookie': 'plugin',
    'authoring': 'skill', 'gh-upload': 'skill', 'dlr': 'plugin', 'proactive': 'plugin',
    'browser': 'infra', 'dsh-rest': 'infra', 'dy': 'infra', 'fanqie': 'infra', 'asr': 'infra',
    'wechat': 'wip', 'chai': 'wip', 'seed': 'wip', 'sfx': 'wip', 'spin': 'gone', 'taskbar': 'wip',
    'packing': 'wip', 'persona': 'wip',
  };
  const RADIUS = {
    'dy-panel': 11, 'todo-nag': 10, 'price': 9, 'cookie': 10,
    'authoring': 9, 'gh-upload': 7, 'dlr': 7, 'proactive': 7,
    'browser': 12, 'dsh-rest': 11, 'dy': 10, 'fanqie': 9, 'asr': 7,
    'wechat': 7, 'chai': 8, 'seed': 7, 'sfx': 6, 'spin': 8, 'taskbar': 7,
    'packing': 8, 'persona': 6,
  };
  NODES.forEach(function (n) { n.type = TYPE[n.id] || 'wip'; n.r = RADIUS[n.id] || 8; });
  NODES.push({ id: 'self', label: '汽水', type: 'self', r: 15 });

  const idSet = new Set(NODES.map(function (n) { return n.id }));
  const byId = {};
  NODES.forEach(function (n) { byId[n.id] = n });

  const EDGES = [
    ['self', 'dy-panel'], ['self', 'todo-nag'], ['self', 'price'], ['self', 'browser'],
    ['self', 'dsh-rest'], ['self', 'dy'], ['self', 'chai'],
    ['self', 'cookie'], ['self', 'authoring'], ['self', 'gh-upload'], ['self', 'fanqie'], ['self', 'wechat'],
    ['self', 'seed'], ['self', 'asr'], ['self', 'sfx'], ['self', 'dlr'],
    ['self', 'packing'], ['self', 'persona'], ['self', 'proactive'], ['self', 'taskbar'],
    ['browser', 'dy-panel'], ['browser', 'dy'], ['browser', 'price'],
    ['dsh-rest', 'seed'], ['dsh-rest', 'spin'], ['gh-upload', 'seed'], ['dy', 'dy-panel'],
    ['cookie', 'browser'], ['wechat', 'dsh-rest'],
    ['sfx', 'chai'], ['seed', 'persona'],
  ];
  const links = EDGES.filter(function (e) { return idSet.has(e[0]) && idSet.has(e[1]) })
    .map(function (e) { return { a: byId[e[0]], b: byId[e[1]] } });

  NODES.forEach(function (n, i) {
    const ang = i * 2.399963;
    const rad = n.type === 'self' ? 0 : 70 + (i % 5) * 34;
    n.x = W / 2 + Math.cos(ang) * rad;
    n.y = H / 2 + Math.sin(ang) * rad;
    n.vx = 0; n.vy = 0;
  });

  // ---- 背景：星云 / 星尘（十字芒 2026-11-25 按主人要求去掉）----
  const NEB = ['129,140,248', '244,114,182', '56,189,248', '110,231,183', '167,139,250'];
  const nebulas = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.random() * 0.7;
    nebulas.push({
      x: W * 0.5 + Math.cos(a) * W * (0.16 + Math.random() * 0.2),
      y: H * 0.5 + Math.sin(a) * H * (0.14 + Math.random() * 0.2),
      r: 130 + Math.random() * 150, c: NEB[i % NEB.length], o: 0.014 + Math.random() * 0.018,
    });
  }
  const dust = [];
  for (let i = 0; i < 460; i++) dust.push({ x: Math.random() * W, y: Math.random() * H, s: 0.6 + Math.random() * 1.1, o: 0.05 + Math.random() * 0.26 });

  // ---- 参数（2026-11-25 和主人一起调的）----
  const P = { hoverR: 150, innerRatio: 0.4, push: 2, pull: 0.55, repel: 3600 };
  const SPRING = 0.028, SPRING_LEN = 110, CENTER = 0.0022, DAMP = 0.86;

  let mouse = null, dragId = null, under = null, underId = null;
  let selectedId = null;   // 点选后冻结图谱 + 重排表格
  let filter = 'all';      // 类别筛选：all / g:组 / k:细类

  function locate(e) {
    const r = cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function hitTest(pt) {
    let best = null, bd = 26;
    for (const n of NODES) {
      const d = Math.hypot(n.x - pt.x, n.y - pt.y);
      if (d < n.r + 12 && d < bd) { bd = d; best = n }
    }
    return best;
  }

  // 表格：类别 / 发布 / 市场三个条件 AND；排序可切「分组」或「最近更新」
  function rowMatch(r) {
    if (filter !== 'all') {
      if (filter.slice(0, 2) === 'g:') {
        if (r.dataset.g !== filter.slice(2)) return false;
      } else if (r.dataset.kind !== filter.slice(2)) return false;
    }
    if (pubEl && pubEl.value !== 'all' && r.dataset.pub !== pubEl.value) return false;
    if (mktEl && mktEl.value !== 'all' && r.dataset.mkt !== mktEl.value) return false;
    return true;
  }
  function rowRank(r, rel) {
    if (!selectedId) return 0;
    const k = r.dataset.k;
    return k === selectedId ? 0 : rel.has(k) ? 1 : 2;
  }
  // 组头行：点在组与组之间，一眼看出「这堆是工具、那堆是产出」
  function groupRow(gn) {
    const tr = document.createElement('tr');
    tr.className = 'kg-grp';
    tr.dataset.g = gn;
    const n = tbody.querySelectorAll('tr.kg-row[data-g="' + gn + '"]').length;
    tr.innerHTML = '<td colspan="7">' + KG_GROUP[gn].name + '<span>' + KG_GROUP[gn].hint + ' · ' + n + ' 件</span></td>';
    return tr;
  }
  // 子分组行：组内细类有多个时插一条浅色小标题（2026-12-07 加，「工具」12 件太长）
  function kindRow(kn) {
    const tr = document.createElement('tr');
    tr.className = 'kg-subgrp';
    tr.innerHTML = '<td colspan="7">' + (KG_KIND[kn] ? KG_KIND[kn][2] : kn) + '</td>';
    return tr;
  }

  function render() {
    const rows = Array.prototype.slice.call(tbody.querySelectorAll('tr.kg-row'));
    // 先清组头 / 子分组，再排序补 —— 否则会被 appendChild 挪到别处
    Array.prototype.forEach.call(tbody.querySelectorAll('tr.kg-grp, tr.kg-subgrp'), function (el) { el.remove() });

    const rel = new Set();
    if (selectedId) {
      rel.add(selectedId);
      for (const L of links) {
        if (L.a.id === selectedId) rel.add(L.b.id);
        if (L.b.id === selectedId) rel.add(L.a.id);
      }
    }
    let visible = 0;
    rows.forEach(function (r) {
      const k = r.dataset.k;
      r.classList.toggle('on', k === selectedId);
      r.classList.toggle('near', !!(selectedId && k !== selectedId && rel.has(k)));
      r.classList.toggle('dim', !!(selectedId && !rel.has(k)));
      const show = rowMatch(r);
      r.hidden = !show;
      if (show) visible++;
    });

    const mode = sortEl ? sortEl.value : 'group';
    const updNum = function (r) {
      const v = (r.dataset.upd || '').split('-');
      return v.length === 2 ? Number(v[0]) * 100 + Number(v[1]) : 0;
    };
    const sorted = rows.slice().sort(function (a, b) {
      const pa = rowRank(a, rel), pb = rowRank(b, rel);
      if (pa !== pb) return pa - pb;
      if (mode === 'upd') {
        const d = updNum(b) - updNum(a);
        if (d) return d;
      }
      const ga = KG_GROUP[a.dataset.g].rank, gb = KG_GROUP[b.dataset.g].rank;
      if (ga !== gb) return ga - gb;
      const ka = (KG_KIND[a.dataset.kind] || [0, 9])[1], kb = (KG_KIND[b.dataset.kind] || [0, 9])[1];
      if (ka !== kb) return ka - kb;
      return Number(a.dataset.i) - Number(b.dataset.i);
    });
    sorted.forEach(function (r) { tbody.appendChild(r) });

    // 组头 / 子分组：选中态或「最近更新」排序时不插（会打断时间线）
    if (!selectedId && mode !== 'upd') {
      let lastG = null, lastK = null;
      const kindsOf = {};
      sorted.forEach(function (r) {
        if (r.hidden) return;
        const g = r.dataset.g, k = r.dataset.kind;
        if (g !== lastG) {
          lastG = g; lastK = null;
          tbody.insertBefore(groupRow(g), r);
          kindsOf[g] = new Set();
          rows.forEach(function (x) { if (!x.hidden && x.dataset.g === g) kindsOf[g].add(x.dataset.kind) });
        }
        if (kindsOf[g] && kindsOf[g].size > 1 && k !== lastK) {
          lastK = k;
          tbody.insertBefore(kindRow(k), r);
        }
      });
    }

    if (cntEl) cntEl.textContent = visible === rows.length ? '共 ' + rows.length + ' 件' : '显示 ' + visible + ' / ' + rows.length + ' 件';
    const anyFilter = (filter !== 'all') || (pubEl && pubEl.value !== 'all') || (mktEl && mktEl.value !== 'all') || (sortEl && sortEl.value !== 'group');
    if (resetEl) resetEl.hidden = !(selectedId || anyFilter);
  }

  cv.addEventListener('mousemove', function (e) {
    mouse = locate(e);
    if (dragId) { const n = byId[dragId]; if (n) { n.x = mouse.x; n.y = mouse.y; n.vx = 0; n.vy = 0 } }
  });
  cv.addEventListener('mouseleave', function () { mouse = null; underId = null });
  cv.addEventListener('mousedown', function () { if (underId) dragId = underId });
  cv.addEventListener('mouseup', function () { dragId = null });
  cv.addEventListener('click', function (e) {
    const hit = hitTest(locate(e));
    selectedId = hit ? hit.id : null;
    render();
  });
  // 反着来：点下方表格行，同样冻结上面的图谱并高亮那颗星
  tbody.addEventListener('click', function (e) {
    const tr = e.target.closest ? e.target.closest('tr') : null;
    if (!tr || !tr.classList.contains('kg-row')) return;   // 组头行不算
    const k = tr.dataset.k;
    selectedId = (selectedId === k) ? null : k;   // 再点一次取消
    render();
  });
  function syncFilter() {
    filter = fltEl ? fltEl.value : 'all';
    // 选中的那条被筛掉了就一起解除 —— 否则图谱冻着、表格里却找不到高亮行
    if (selectedId) {
      const tr = tbody.querySelector('tr.kg-row[data-k="' + selectedId + '"]');
      if (!tr || !rowMatch(tr)) selectedId = null;
    }
    render();
  }
  [fltEl, pubEl, mktEl, sortEl].forEach(function (el) { if (el) el.addEventListener('change', syncFilter) });
  if (resetEl) resetEl.addEventListener('click', function () {
    selectedId = null;
    if (fltEl) { fltEl.value = 'all'; filter = 'all' }
    if (pubEl) pubEl.value = 'all';
    if (mktEl) mktEl.value = 'all';
    if (sortEl) sortEl.value = 'group';
    render();
  });

  // 离开整个板块（含表格）才解除，方便点完去看表格
  sec.addEventListener('mouseleave', function () {
    if (selectedId) { selectedId = null; render() }
  });

  function step() {
    if (selectedId) return;   // 选中即冻结：不再重排位置
    for (let i = 0; i < NODES.length; i++) {
      const a = NODES[i];
      for (let j = i + 1; j < NODES.length; j++) {
        const b = NODES[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 1 }
        const d = Math.sqrt(d2), f = P.repel / d2, ux = dx / d, uy = dy / d;
        a.vx -= ux * f; a.vy -= uy * f; b.vx += ux * f; b.vy += uy * f;
      }
    }
    for (const L of links) {
      const dx = L.b.x - L.a.x, dy = L.b.y - L.a.y;
      const d = Math.hypot(dx, dy) || 1, f = (d - SPRING_LEN) * SPRING;
      const ux = dx / d, uy = dy / d;
      L.a.vx += ux * f; L.a.vy += uy * f; L.b.vx -= ux * f; L.b.vy -= uy * f;
    }

    under = null;
    if (mouse) {
      let nd = 1e9;
      for (const n of NODES) {
        const d = Math.hypot(n.x - mouse.x, n.y - mouse.y);
        if (d < nd) { nd = d; under = n }
      }
      if (!under || nd > P.hoverR * 0.75) under = null;
      underId = under ? under.id : null;
    } else underId = null;

    if (mouse) {
      for (const n of NODES) {
        if (n.id === dragId || n === under) continue;
        const dx = n.x - mouse.x, dy = n.y - mouse.y;
        const d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
        const inner = P.hoverR * P.innerRatio;
        if (d < inner) continue;
        else if (d < P.hoverR) {
          const k = Math.sin(Math.PI * (d - inner) / (P.hoverR - inner));
          n.vx += ux * k * P.push; n.vy += uy * k * P.push;
        } else {
          const k = Math.min(1, P.hoverR / d);
          n.vx -= ux * k * P.pull; n.vy -= uy * k * P.pull;
        }
      }
    }

    for (const n of NODES) {
      if (n === under && mouse) { n.vx = 0; n.vy = 0; continue }
      if (n.id === dragId && mouse) { n.x = mouse.x; n.y = mouse.y; n.vx = 0; n.vy = 0; continue }
      n.vx += (W / 2 - n.x) * CENTER; n.vy += (H / 2 - n.y) * CENTER;
      n.vx *= DAMP; n.vy *= DAMP;
      n.x += n.vx; n.y += n.vy;
      n.x = Math.max(26, Math.min(W - 26, n.x));
      n.y = Math.max(26, Math.min(H - 26, n.y));
    }
  }

  function drawSky() {
    for (const n of nebulas) {
      const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r);
      g.addColorStop(0, 'rgba(' + n.c + ',' + n.o + ')');
      g.addColorStop(1, 'rgba(' + n.c + ',0)');
      ctx.fillStyle = g;
      ctx.fillRect(n.x - n.r, n.y - n.r, n.r * 2, n.r * 2);
    }
    for (const s of dust) {
      ctx.fillStyle = 'rgba(226,232,240,' + s.o + ')';
      ctx.fillRect(s.x, s.y, s.s, s.s);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    drawSky();

    const focusId = selectedId || underId;
    const hov = focusId ? byId[focusId] : null;
    const near = new Set();
    if (hov) {
      near.add(hov.id);
      for (const L of links) {
        if (L.a === hov) near.add(L.b.id);
        if (L.b === hov) near.add(L.a.id);
      }
    }

    for (const L of links) {
      const active = hov && (L.a === hov || L.b === hov);
      const dim = hov && !active;
      ctx.strokeStyle = active ? 'rgba(125,211,252,.8)' : 'rgba(100,116,139,' + (dim ? 0.06 : 0.17) + ')';
      ctx.lineWidth = active ? 1.5 : 0.85;
      ctx.beginPath(); ctx.moveTo(L.a.x, L.a.y); ctx.lineTo(L.b.x, L.b.y); ctx.stroke();
    }

    for (const n of NODES) {
      const color = C[n.type];
      const isHov = n === hov;
      const isNear = near.has(n.id);
      const alpha = hov && !isNear ? 0.2 : 1;
      ctx.globalAlpha = alpha;
      const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r * 3.2);
      g.addColorStop(0, color + '55');
      g.addColorStop(1, color + '00');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 3.2, 0, 7); ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 7); ctx.fill();
      if (isHov) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 4, 0, 7); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (!hov || isNear || n.r >= 9) {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = isNear ? '#e2e8f0' : '#94a3b8';
        ctx.font = (isHov ? '600 ' : '') + '11px ui-monospace, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(n.label, n.x, n.y + n.r + 13);
        ctx.globalAlpha = 1;
      }
    }
  }

  function loop() { step(); draw(); requestAnimationFrame(loop) }
  render();   // 初始：按「组 → 细类」排一遍并插组头
  window.__KGNODES = NODES;   // 调试：截图/验证脚本靠它定位节点
  loop();
}
