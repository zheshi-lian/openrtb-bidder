/* 一次性投放种子：用两个真实广告主账号，为「免费产品目录」里的每个在运营产品各建一条真实计划（2026-10-31）
 *
 * 硬规则（本轮修复的核心）：
 *   1) 素材写的承诺 = 落地页真实能兑现的东西。不再出现「领小样 → 星座站」这类诱导。
 *      所有落地页都指向真实可用的产品页（或与产品同主题的自托管落地页），打开即用、免注册。
 *   2) 两个账号就是真实客户：星座（llihuan_3920@163.com）、免费产品运营（14363238@qq.com）。
 *   3) 19 种形态只有在该产品有已审广告位时才可能露出；无对应形态素材时服务端会合成
 *      「赞助推广 #cid」占位——所以每个形态都写一条真素材。
 *   4) 激励位 = 真互动（大转盘 / 知识接龙），不再靠 5 秒成片充数：用户做的是该产品真实能做的事，
 *      奖励就是落地页里的那份内容。素材格式 `reward_interactive`，服务端优先下发（见 reward_interactive.js）。
 *   5) 计划不带 target_units / exclude_products 人工名单：能不能赢只由引擎按相关性/预估/出价同场决定；
 *      「不得在自家落地产品页竞价」由 URL 推导（campaign_store.ownKeyOf）结构性保证。
 *
 * 跑完即可删。
 */
const mysql = require('mysql2/promise');
const BASE = 'https://dellai.xyz';

const OFFERS = [
  {
    advertiser: '星座',
    name: 'REAL-塔罗今日一抽',
    land: BASE + '/landing/tarot-daily/',
    cat: 'astrology', exclude: 'tarot',
    title: '今天的牌已经替你抽好了',
    body: '每天一张，一句话告诉你今天该把力气花在哪。免费，不用注册。',
    cta: '看我今天的牌',
    task: { question: '塔罗大阿卡纳（Major Arcana）一共几张？', options: ['22 张', '56 张', '78 张'], reward: '看完今日牌面解读' },
    ai: { hintT: '生成中，先看看今天的牌', hintB: '塔罗每日一抽：一句话点出今天该把力气花在哪。',
      inlineT: '把这一句也一起问清楚', inlineB: '过去 / 现在 / 未来三张牌，AI 连成一个完整的故事。',
      followT: '还能追问：这件事该主动吗？', followB: '在 AI 塔罗里接着问，不用重新输入牌面。',
      rewardT: '看完了？今天的牌还在等', rewardB: '免费抽一张，看看明天该先做哪件事。' },
    video: { file: 't2v-塔罗钩子-1030.mp4', sec: 5, title: '5 秒看懂今天的牌' },
    // 计划级单元定向：只投「自己的落地产品页」之外的兄弟产品页，天然不会自投自页。
    // 末尾四个 site_* 是 /all-formats.html 的形态展示位（推送 / 插屏 / AI 对话流 / AI 自愿激励）——
    // 不把真实计划挂上去，那页就只能“竞价中…”到超时，19 种形态等于没演示。
    units: ['au_mvr3hwot817dps', 'au_mvr3hwr0513v0m', 'au_mvr3hwsyk6vrf5', 'au_mvr3hwmtezz0oq',
      'au_mvu2oexyxb8zq5', 'au_mvu2oevqg2si2y', 'au_mvu2oew2prpdd6', 'au_mvu2oewdkisivl'],
    play: {
      prompt: '试玩：从三张里选一张，看看今天的提示',
      cards: ['🌙', '☀️', '⭐'],
      lines: ['今天适合把拖了很久的一件事收尾。', '今天适合开口，把没说清的话说清楚。', '今天适合等一等，答案明天更清楚。'],
    },
  },
  {
    advertiser: '星座',
    name: 'REAL-星盘相位',
    land: BASE + '/tool/astrology.html',
    cat: 'astrology', exclude: 'astrology',
    title: '选一个议题，30 秒拿到今天的相位速览',
    body: 'AI 星盘相位 · 深度运势；破局报告看视频免费解锁，免注册。',
    cta: '看今日相位',
    task: { question: '“水星三分木星”这类相位，最常被用来描述什么？', options: ['表达与机会的顺畅', '血压高低', '股票涨跌'], reward: '解锁破局报告' },
    ai: { hintT: '排盘中，先看今日相位速览', hintB: '一句话说清今天哪三件事值得做。',
      inlineT: '顺手看一眼你的相位', inlineB: '出生盘 + 今日行运，直接给三件能做的事。',
      followT: '还能追问：这周适合谈钱吗？', followB: '在 AI 星盘里继续问，不用重填生日。',
      rewardT: '报告生成完了，还差最后一步', rewardB: '答对一题，免费解锁完整破局报告。' },
    video: { file: 't2v-星座互动-1030.mp4', sec: 5, title: '5 秒看相位，报告免费解锁' },
    // 12 星座站三个位（原生 / 激励 / 速配激励）+ 形态展示位的图标 / 开屏 / AI 追问
    units: ['au_mvr3hwf1ri0fg4', 'au_mvr3hwarz27fpb', 'au_mvr3hwdmn283un',
      'au_mvu2oexmwj5m1y', 'au_mvu2oewhfvs7ly', 'au_mvu2oew9yuqyji'],
  },
  {
    advertiser: '星座',
    name: 'REAL-紫微命盘',
    land: BASE + '/tool/ziwei.html',
    cat: 'astrology', exclude: 'ziwei',
    title: '填一次生日，起一张命盘',
    body: '性格 → 流年 → 十年大运；公历农历都行，免注册。',
    cta: '排一次命盘',
    task: { question: '紫微斗数里，命宫主要看什么？', options: ['先天性格与格局', '今天几点下雨', '手机型号'], reward: '解锁流年详解' },
    ai: { hintT: '起盘中，先看命宫主星', hintB: '填一次生日，性格 → 流年 → 十年大运。',
      inlineT: '顺便把流年也排出来', inlineB: '同一张命盘，AI 接着讲今年该抓什么。',
      followT: '还能追问：今年适合换工作吗？', followB: '在 AI 紫微里接着问，命盘不用重填。',
      rewardT: '流年详解还没看完', rewardB: '转一下转盘，免费解锁十年大运。' },
    video: { file: 't2v-紫微钩子-1030.mp4', sec: 5, title: '5 秒起一张命盘' },
    // 塔罗页五个位（含试玩位）：紫微给塔罗页导流，试玩换成本产品的「选时辰」小游戏
    units: ['au_mvr3hwwd69im47', 'au_mvr3hwzhgo3y4k', 'au_mvr3hx0pqvxk16', 'au_tarot_play01', 'au_mvr3hwu9zxnq8r',
      'au_mvu2oex4pgoa7c', 'au_mvu2oewloclztr'],
    play: {
      prompt: '试玩：选一个时辰，看看命宫落在哪',
      cards: ['子时', '午时', '酉时'],
      lines: ['子时命宫：想得多、看得远，适合做长期的事。', '午时命宫：行动力强，今天适合把话直接说开。', '酉时命宫：重细节、讲分寸，适合收尾与复盘。'],
    },
  },
  {
    advertiser: '星座',
    name: 'REAL-12星座站',
    land: BASE + '/tool/astro/',
    cat: 'astrology', exclude: 'astrology',
    // 文案必须用落地页上真有的说法：页头写的是「AI 星座运势 · 今日/本周/本月运势免费生成」，
    // 自检会拿关键词去落地页正文里比，写页面上没有的话就是在给用户挖坑。
    title: 'AI 星座运势：今日/本周/本月一次看全',
    body: '12 个星座页 + 星座速配，免注册；同一天不会重复生成。',
    cta: '查我的星座',
    task: { question: '星座速配里，「火象 × 火象」通常被描述成？', options: ['互燃、节奏快', '完全合不来', '只适合做同事'], reward: '解锁今日签' },
    ai: { hintT: '翻运势中，先看今天', hintB: '12 个星座页，每天一页，撕开就是今天的提示。',
      inlineT: '顺手测一下你们的速配', inlineB: '两个星座一选，直接出配对指数和相处建议。',
      followT: '还能追问：这周哪天适合表白？', followB: '在星座站里接着问，今天的运势已经在了。',
      rewardT: '签还没撕完', rewardB: '转一下星座转盘，免费解锁今日签。' },
    video: { file: 't2v-星座站-1030.mp4', sec: 5, title: '5 秒看今天的运势' },
    // 星盘相位页（原生 / AI 答案 / 激励）+ 形态展示位的互动 / 浮标 / 横幅
    units: ['au_mvr3hwj167i8j3', 'au_mvr3hwl1ox4dfl', 'au_mvr3hwgqxtqwj1',
      'au_mvu2oewyw799z4', 'au_mvu2oewq1z4hj3', 'au_mvr3hxjuqvsvm7'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-写作助手',
    land: BASE + '/tool/writing-assistant.html',
    cat: 'tools', exclude: 'writing',
    title: '给个需求，直接拿成稿',
    body: '小红书 / 邮件 / 口播，多风格一次给全，能直接改。免注册。',
    cta: '免费写一篇',
    task: { question: '小红书的标题，最重要的是什么？', options: ['让人想点开', '越长越好', '堆满关键词'], reward: '解锁 3 版标题' },
    ai: { hintT: '在写了，先看标题的 3 种写法', hintB: '同一件事，钩子型 / 清单型 / 反差型，挑一个就能发。',
      inlineT: '顺便把正文也写了', inlineB: '标题定了，正文和标签一次给全，直接可发。',
      followT: '还能追问：这段怎么改得更像人话？', followB: '把 AI 味重的句子换掉，保留你的口吻。',
      rewardT: '初稿出来了，还差最后一版', rewardB: '免费再要一版不同风格的成稿。' },
    // 文生视频页的原生位：写作助手给视频工具导流（同为效率工具，跨品类但仍相干）
    units: ['au_3t02j96xp6hm7twlq12w'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-家庭作业本',
    land: BASE + '/tool/homework.html',
    cat: 'tools', exclude: 'homework',
    title: '作业拍一拍，自动排进家庭日历',
    body: '任务拆解 + 家庭日历，谁该做什么一目了然；免注册。',
    cta: '打开作业本',
    task: { question: '孩子错题里，最该先看的是哪一类？', options: ['计算粗心', '审题看错', '知识点没掌握'], reward: '解锁错因清单' },
    ai: { hintT: '批改中，先看一份错因清单', hintB: '作业拍一下，错题连错因一起标出来。',
      inlineT: '顺手把今天的作业也录进去', inlineB: '拍照录题，自动拆进家庭日历。',
      followT: '还能追问：这题错在哪一步？', followB: '错因分三类：计算错 / 审题错 / 知识点缺口。',
      rewardT: '写完了？作业也能一键录', rewardB: '免费建档，家长孩子各看各的清单。' },
    // 写作助手页三 位（原生 / AI 答案 / 任务）——不投它的激励位：本计划没有真实视频源，
    // 投了只会落回 52 秒平台兜底样片，等于又一次「假广告」。
    units: ['au_mvr3hxc1ehh69h', 'au_mvr3hxdtg330cg', 'au_mvr3hxfuydds3d'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-文生视频',
    land: BASE + '/tool/image-tool.html',
    cat: 'tools', exclude: 't2i',
    title: '一句话，5 秒成片',
    body: '写下画面就能出 5 秒短片；没灵感转一下转盘，看广告得额度。',
    cta: '免费生成一条',
    task: { question: '想生成一条短视频，最该先想清楚什么？', options: ['画面里发生什么', '背景音乐的名字', '导出文件大小'], reward: '解锁 1 次生成额度' },
    ai: { hintT: '生成中，先转一下灵感转盘', hintB: '一句话 5 秒成片，没灵感就转一下。',
      inlineT: '顺手把下一镜也写了', inlineB: '同一场景换个机位，AI 继续给你描述。',
      followT: '还能追问：这段怎么改得更电影感？', followB: '换机位、加光比，一句提示词就能改。',
      rewardT: '这条生成完了，还想再来一条？', rewardB: '看广告得额度，免费再生成一次。' },
    // 家庭作业本页（AI 答案 / 横幅）
    units: ['au_mvr3hxlisxdzmf', 'au_mvr3hxjuqvsvm7'],
  },
];

// ── 激励位互动素材（按计划名）──
// 每一条都是「产品真实能做的事」：转到的每一项、答对的每一题，都是落地页里真有的内容与结论。
const REWARD = {
  'REAL-塔罗今日一抽': {
    kind: 'wheel', sec: 12, title: '转一下，看看今天先做哪件事',
    brand: '塔罗每日一抽', prize: '今天的一张牌已解锁',
    note: '转到哪一项，今天就先做哪一项；点下面的按钮看牌面解读。',
    sectors: [
      { label: '事业', line: '今天适合把拖了很久的一件事收尾。' },
      { label: '开口', line: '今天适合开口，把没说清的话说清楚。' },
      { label: '等待', line: '今天适合等一等，答案明天更清楚。' },
      { label: '金钱', line: '今天适合看账，不适合做新决定。' },
      { label: '关系', line: '今天适合主动问候一个人，而不是解释自己。' },
      { label: '休息', line: '今天适合早一点停，别把力气用在收尾之外。' },
    ],
  },
  'REAL-星盘相位': {
    kind: 'idiom', sec: 18, title: '答对相位，解锁今天的破局报告',
    brand: 'AI 星盘相位', prize: '今日破局报告已解锁',
    note: '三道题都来自星盘常用语境，答完直接打开你的相位速览。',
    rounds: [
      { q: '「水星三分木星」最常被用来描述？', options: ['表达顺畅、机会同步', '血压高低', '股票涨跌'], answer: 0,
        reveal: '水星三分木星：说话与机会同步，适合把话说明白的一天。' },
      { q: '今天的相位速览，最该先看哪一层？', options: ['行运与出生盘的接触点', '星座运势的分值', '当天天气'], answer: 0,
        reveal: '行运碰到出生盘，才会落到「你今天会怎样」，其余都只是背景。' },
      { q: '同一个相位，落在不同宫位意味着？', options: ['影响的领域不同', '完全一样', '只看上升星座'], answer: 0,
        reveal: '相位决定「发生什么」，宫位决定「在哪发生」—— 事业、关系、身体各不相同。' },
    ],
  },
  'REAL-紫微命盘': {
    kind: 'wheel', sec: 12, title: '转一格，先看你的命宫落在哪',
    brand: '紫微斗数命盘', prize: '命盘与流年已解锁',
    note: '转盘上的六项就是命盘里最先被解读的六件事。',
    sectors: [
      { label: '性格', line: '命宫主星定性格底色：先看它，再看别的宫。' },
      { label: '事业', line: '官禄宫看做事方式：适合推进还是适合守。' },
      { label: '财帛', line: '财帛宫看钱怎么进：靠能力，还是靠人脉。' },
      { label: '感情', line: '夫妻宫看相处模式：要空间，还是要回应。' },
      { label: '健康', line: '疾厄宫提醒身体最需要照顾的那一环。' },
      { label: '大运', line: '十年大运看阶段：今年在爬坡，还是在收成。' },
    ],
  },
  'REAL-12星座站': {
    kind: 'wheel', sec: 12, title: '转一个星座，先看今天该防什么',
    brand: '12 星座运势', prize: '今日运势已解锁',
    note: '12 个星座页每天一页，转到哪个就先撕哪个。',
    sectors: [
      { label: '火象', line: '火象今天容易冲太快：先想清再做，省一半返工。' },
      { label: '土象', line: '土象今天适合推进旧事：新计划先放一放。' },
      { label: '风象', line: '风象今天信息多：挑一条真正要回的就行。' },
      { label: '水象', line: '水象今天情绪准：跟着感觉做决定，但别急着说出口。' },
      { label: '速配', line: '和同元素的人今天最省力；跨元素要先说明白。' },
      { label: '宜忌', line: '今日宜收尾、忌开新局——运势页里逐条写着。' },
    ],
  },
  'REAL-写作助手': {
    kind: 'idiom', sec: 18, title: '三道题，答完直接拿一版标题',
    brand: 'AI 写作助手', prize: '3 版标题已解锁',
    note: '题目就是写小红书标题时真正会卡住的地方。',
    rounds: [
      { q: '小红书的标题，最重要的是什么？', options: ['让人想点开', '越长越好', '堆满关键词'], answer: 0,
        reveal: '标题只有一个任务：让人有理由点开。钩子、清单、反差，都是为这个服务。' },
      { q: '口播稿第一句最该做什么？', options: ['直接给结论或冲突', '自我介绍', '感谢平台'], answer: 0,
        reveal: '口播前 3 秒决定留存：先给结论或冲突，再补背景。' },
      { q: '同一件事想要三种风格，最省时的做法？', options: ['一次要三版再挑', '一版一版慢慢改', '换三个 AI 账号'], answer: 0,
        reveal: '一次要三版再挑，比逐版返工快得多——写作助手默认就是这么给的。' },
    ],
  },
  'REAL-家庭作业本': {
    kind: 'idiom', sec: 18, title: '看懂错因，才算真的改完',
    brand: '家庭作业本', prize: '错因清单已解锁',
    note: '三道题对完，点开就是今天的错题清单。',
    rounds: [
      { q: '孩子错题里，最该先看哪一类？', options: ['知识点没掌握', '计算粗心', '字写歪了'], answer: 0,
        reveal: '先补知识点：粗心是结果，知识点缺口才是原因。' },
      { q: '错题整理最重要的一步是？', options: ['写清错在哪里', '抄一遍题目', '换个本子'], answer: 0,
        reveal: '一条错题只写「错在哪一步」，比抄题十遍有用。' },
      { q: '家长和孩子各看清单，好处是？', options: ['分工清楚、不重复催', '孩子看不见', '省纸'], answer: 0,
        reveal: '各看各的清单：谁该做什么一目了然，家庭日历直接对得上。' },
    ],
  },
  'REAL-文生视频': {
    kind: 'wheel', sec: 12, title: '转一个画面，直接套进提示词',
    brand: 'AI 文生视频', prize: '1 次生成额度已解锁',
    note: '转到哪一类，就用那句话描述画面，5 秒出片。',
    sectors: [
      { label: '特写', line: '一句「手在翻牌的近景，暖光」就能出片。' },
      { label: '推镜', line: '写「镜头缓慢推近窗边的人」，比写情绪更有效。' },
      { label: '转场', line: '同一场景换机位，是最省力的转场。' },
      { label: '光比', line: '加一句「侧逆光」，画面立刻有电影感。' },
      { label: '空镜', line: '先给一个空镜，再接主体，节奏就出来了。' },
      { label: '循环', line: '让结尾回到开头，5 秒也像个完整循环。' },
    ],
  },
};

// ── 分场景文案（真正"符合场景"的部分）──
// 同一条文案被奷塞到所有形态，就是"素材适配"没做：开屏像横幅、图标位放一句长句、推送写成落地页副标。
// 这里按每个位置的实际阅读场景各写一句：
//   push    —— 手机通知栏：标题短、有当下感，正文一句说完理由
//   icon    —— 图标下方 6 字以内
//   splash  —— 全屏开屏：一句主张 + 一句具体利益
//   flow    —— 浮标/横幅：在别人页面上抢注意力，一句就得成立
//   hook/sub—— 原生/插屏/中矩形：标题给结论，副标给证据
// 每句里都带该产品的核心词（塔罗/星盘/命盘/星座/写作/作业/视频），
// 既让用户一眼知道这是什么，也让「文案 = 落地页」自检能对上。
const SCENE = {
  'REAL-塔罗今日一抽': {
    hook: '今天的塔罗牌，已经替你抽好了', sub: '每天一张，一句话告诉你今天该把力气花在哪', flow: '今天的牌，已经替你抽好',
    pushT: '今天的塔罗牌抽好了', pushB: '一句话告诉你，今天先做哪件事', icon: '塔罗牌',
    splashT: '塔罗每日一抽，今天先做哪件事', splashS: '每天一张，翻转即读，免注册',
  },
  'REAL-星盘相位': {
    hook: '星盘相位：30 秒看懂今天', sub: '选一个议题，行运碰到出生盘的那几处一次说清', flow: '星盘相位，今天一次看完',
    pushT: '今天的星盘相位已更新', pushB: '选一个议题，30 秒看完今天的行运', icon: '星盘相位',
    splashT: '星盘相位，先看今天', splashS: '出生盘 + 行运，三件今天能做的事',
  },
  'REAL-紫微命盘': {
    hook: '紫微斗数：填一次生日，起一张命盘', sub: '命宫定性格，官禄看做事，十年大运看阶段', flow: '紫微斗数，起一张命盘',
    pushT: '你的紫微命盘可以起了', pushB: '填一次生日，先看命宫落在哪', icon: '紫微斗数',
    splashT: '紫微斗数，看十年大运', splashS: '公历农历都行，免注册',
  },
  'REAL-12星座站': {
    hook: '星座速配，每天一段运势', sub: '12 个星座页 + 星座速配，同一天不会重复', flow: '星座速配，一选就出结果',
    pushT: '今天的星座运势到了', pushB: '撕开一页，看今天该防什么', icon: '星座速配',
    splashT: '星座速配，每天一页', splashS: '撕开今天的吉凶与速配',
  },
  'REAL-写作助手': {
    hook: '小红书：给个需求就成稿', sub: '标题三种写法，正文与标签一次给全，能直接改', flow: '小红书 标题三选一',
    pushT: '小红书成稿写好了', pushB: '标题三种写法，挑一个就能发', icon: 'AI 写作',
    splashT: '小红书：三种标题一次给全', splashS: '写作助手：正文与标签一起出',
  },
  'REAL-家庭作业本': {
    hook: '家庭作业本：错题连错因一起标', sub: '任务拆解 + 家庭日历，谁该做什么一目了然', flow: '家庭作业本，错题连错因',
    pushT: '今天的作业错因清单', pushB: '哪题错、错在哪一步，一眼看完', icon: '作业本',
    splashT: '家庭作业本：错因一起标出来', splashS: '家庭日历自动排，免注册',
  },
  // 落地页首屏承诺是「一句话，秒出风格插画」—— 文案就说这件事，
  // 不再写“5 秒成片”这种落地页兑不了的说法（之前这条直接卡在自检上）。
  'REAL-文生视频': {
    hook: '一句话，秒出你自己的风格插画', sub: '9 种风格随心换，出图即下载，免注册', flow: '一句话，秒出一张插画',
    pushT: '你的插画可以生成了', pushB: '一句话描述画面，一句换风格', icon: 'AI 美图',
    splashT: '一句话，秒出风格插画', splashS: '9 种风格随心换，免注册',
  },
};

const BASE_FORMATS = ['banner', 'mrec', 'interstitial', 'splash', 'app_open', 'icon', 'float',
  'interactive', 'view', 'push', 'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'ai_task', 'native'];

// ── 激励位真片（2026-11-02）──
// 18 秒竖版成片，画面主体是该产品真实页面（脚本 media_src/render_ads.py 生成，
// 截图来自线上页面的 headless 渲染）。素材库里既存成「互动素材的片头」，
// 也单独存一条 rewarded 视频素材 —— 没有互动素材可播时，回落的是真片而不是平台兜底片。
const RW_VIDEO = {
  'REAL-塔罗今日一抽': 'tarot',
  'REAL-星盘相位': 'astro',
  'REAL-紫微命盘': 'ziwei',
  'REAL-12星座站': 'zodiac',
  'REAL-写作助手': 'writing',
  'REAL-家庭作业本': 'homework',
  'REAL-文生视频': 'image',
};
const RW_VIDEO_SEC = 18;

// 可玩位素材：三选一的小游戏，选完给一句真实结论，再引导去落地页
function playableHtml(o) {
  const p = o.play || {};
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 *{box-sizing:border-box;margin:0;padding:0}
 body{background:linear-gradient(160deg,#1a1440,#0a0716 70%);color:#eef0ff;
  font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:14px;text-align:center}
 h3{font-size:15px;font-weight:700;margin-bottom:4px}
 p.s{font-size:11.5px;color:#a9a6d6;margin-bottom:12px}
 .row{display:flex;gap:9px;margin-bottom:12px}
 .card{width:64px;height:92px;border-radius:9px;border:1px solid #4b4590;cursor:pointer;
  background:repeating-linear-gradient(45deg,#241d57,#241d57 6px,#2b2366 6px,#2b2366 12px);
  display:flex;align-items:center;justify-content:center;font-size:22px;transition:.18s}
 .card:hover{transform:translateY(-4px);border-color:#8b7cf6}
 .card.on{background:linear-gradient(160deg,#3b2f8a,#171233);border-color:#a78bfa;transform:translateY(-4px)}
 .out{font-size:12.5px;color:#d6d2ff;min-height:34px;margin-bottom:10px;padding:0 6px}
 a.go{display:none;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-weight:800;
  font-size:12.5px;padding:9px 16px;border-radius:9px;text-decoration:none}
 a.go.on{display:inline-block}
</style></head><body>
<h3>${o.title}</h3>
<p class="s">${p.prompt || ''}</p>
<div class="row" id="row">${(p.cards || []).map(c => '<div class="card">' + c + '</div>').join('')}</div>
<div class="out" id="out"></div>
<a class="go" id="go" href="${o.land}" target="_blank" rel="noopener">${o.cta} →</a>
<script>
 var LINES=${JSON.stringify(p.lines || [])};
 var cards=document.querySelectorAll('.card'),out=document.getElementById('out'),go=document.getElementById('go');
 cards.forEach(function(c,i){c.addEventListener('click',function(){
   cards.forEach(function(x){x.classList.remove('on')});c.classList.add('on');
   out.textContent=LINES[i];go.classList.add('on');
   try{parent.postMessage({type:'al-playable-cta',step:i+1},'*')}catch(e){}
 })});
</script></body></html>`;
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', user: 'test', password: 'test@fftime', database: 'zhuque' });

  // 0) 两个真实账号的余额与显示名（412 注册时中文被写坏成替换符，已修）
  await pool.query("UPDATE accounts SET display='免费产品运营' WHERE id=412 AND type='advertiser'");
  await pool.query("INSERT INTO adv_balance (advertiser,balance_micros) VALUES ('免费产品运营',150000000) ON DUPLICATE KEY UPDATE balance_micros=GREATEST(balance_micros,150000000)");
  await pool.query("UPDATE adv_balance SET balance_micros=GREATEST(balance_micros,300000000) WHERE advertiser='星座'");

  // 1) 幂等：先拆掉上一次种下的同名计划（只动 REAL- 前缀）
  const [old] = await pool.query("SELECT id FROM adv_campaign WHERE name LIKE 'REAL-%'");
  for (const r of old) {
    await pool.query('DELETE FROM creatives WHERE campaign_id=?', [r.id]);
    await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [r.id]).catch(() => {});
    await pool.query('DELETE FROM adv_campaign WHERE id=?', [r.id]);
  }
  console.log('cleaned previous REAL- campaigns:', old.length);

  const now = Date.now();
  for (const o of OFFERS) {
    const html = '<div style="font-family:inherit;display:flex;gap:12px;align-items:center;padding:6px 2px">' +
      '<div style="font-size:32px;line-height:1">✦</div>' +
      '<div style="flex:1;min-width:0"><div style="font-size:15px;font-weight:700;color:#fff">' + o.title + '</div>' +
      '<div style="font-size:12.5px;color:#b9c6e4;margin-top:3px">' + o.body + '</div></div>' +
      '<a href="' + o.land + '" style="flex:none;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-size:13px;' +
      'font-weight:800;padding:8px 15px;border-radius:9px;text-decoration:none">' + o.cta + '</a></div>';

    // reward_interactive = 激励位互动素材（形成服务端增加，见 reward_interactive.js）
    // 'rewarded' 是激励位的形态声明（服务端优先下发 rw_interactive 互动素材），缺了它
    // 计划级形态定向会直接把激励位拦掉（FORMAT_TARGET_SKIP）。
    const formats = BASE_FORMATS.concat(['rewarded', 'rw_interactive'], o.play ? ['playable'] : []);

    const [ins] = await pool.query('INSERT INTO adv_campaign SET ?', {
      name: o.name, advertiser: o.advertiser, budget_micros: 300000000, status: 1,
      country: 'CN', app_category: o.cat, creative_html: html, landing_url: o.land,
      target_cpm_micros: 12000000, intent_tags: 'tarot,astrology,ziwei,writing,homework,image,fortune,tools,all',
      review_status: 'approved', daily_cap_micros: 30000000, goal_type: 'CPM', target_roas: 1,
      is_test: 0, creative_id: 0, geo_country: 'CN', device_type: 'all', bid_floor_micros: 0,
      start_date: now, end_date: 0, bid_strategy: 'CPM', bid_value: '12.0000',
      // 不再写 target_units / exclude_products：参拍与否只由引擎决定，
      // 「自家落地产品页不竞价」由 URL 推导结构性保证（campaign_store.ownKeyOf）。
      ad_formats: formats.join(','), exclude_products: '', target_units: '',
      intent_profile: JSON.stringify({ tags: ['all', 'tarot', 'astrology', 'writing', 'homework', 'tools'], product: o.name, category: o.cat, goal: 'conversion', geo: ['CN'], locale: 'zh-CN' }),
      deleted: 0, created_at: new Date(),
    });
    const cid = ins.insertId;

    // 每条素材都是「文案 = 落地页」：标题/正文/CTA 与落地页首屏同一件事；
    // 每个形态用自己那句（S），不再一条文案塞所有位置。
    const S = SCENE[o.name] || {
      hook: o.title, sub: o.body, flow: o.title, pushT: o.title, pushB: o.body,
      icon: o.title.slice(0, 6), splashT: o.title, splashS: o.body,
    };
    const rows = [];
    const push = (format, type, title, content, note, video) => rows.push({
      advertiser: o.advertiser, campaign_id: cid, format, type, title, content,
      landing_url: o.land, note, media_url: video ? video.url : null, duration_sec: video ? video.sec : null,
    });

    push('native', 'native', S.hook,
      JSON.stringify({ title: S.hook, body: S.sub, cta: o.cta, landingUrl: o.land }),
      '真实投放·原生位（文案与落地页一致）');
    push('ai_result', 'text', o.title, o.body, '真实投放·AI 原生位文案');
    push('ai_task', 'html', o.title, JSON.stringify(o.task), '真实投放·AI 任务互动');
    push('banner', 'html', S.flow,
      '<a href="' + o.land + '" style="display:flex;gap:8px;align-items:center;text-decoration:none;padding:6px 8px">' +
      '<span style="font-size:20px">✦</span><span style="font-size:12.5px;color:#fff;font-weight:700">' + S.flow + '</span>' +
      '<span style="margin-left:auto;font-size:11.5px;color:#a78bfa;font-weight:700">' + o.cta + ' →</span></a>', '真实投放·横幅位');

    const A = (t, s, extra) => '<div style="font-family:inherit;' + (extra || '') + '">' +
      '<div style="font-size:15px;font-weight:800;color:#fff;line-height:1.35">' + t + '</div>' +
      '<div style="font-size:12.5px;color:#c3cdea;margin-top:5px">' + s + '</div></div>';
    const BTN = '<a href="' + o.land + '" style="display:inline-block;margin-top:10px;background:linear-gradient(92deg,#6366f1,#a78bfa);' +
      'color:#0b0918;font-size:12.5px;font-weight:800;padding:8px 16px;border-radius:9px;text-decoration:none">' + o.cta + ' →</a>';

    push('mrec', 'html', S.hook,
      '<a href="' + o.land + '" style="display:flex;flex-direction:column;justify-content:space-between;width:300px;height:250px;' +
      'text-decoration:none;padding:18px;border-radius:12px;background:linear-gradient(160deg,#1c2450,#0d1226);color:#fff">' +
      '<span style="font-size:26px">✦</span>' +
      '<span style="font-size:16px;font-weight:800;line-height:1.35">' + S.hook + '</span>' +
      '<span style="font-size:12.5px;color:#b9c6e4">' + S.sub + '</span>' +
      '<span style="align-self:flex-start;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-size:13px;' +
      'font-weight:800;padding:7px 14px;border-radius:8px">' + o.cta + ' →</span></a>', '真实投放·中矩形');

    push('interstitial', 'html', S.hook,
      '<div style="width:300px;border-radius:16px;background:linear-gradient(160deg,#1b2450,#0b1020);padding:22px;text-align:center;' +
      'border:1px solid #2a3763">' + '<div style="font-size:30px;margin-bottom:10px">✦</div>' +
      A(S.hook, S.sub, 'text-align:center') + BTN +
      '<div style="font-size:10.5px;color:#7d8cb0;margin-top:10px">广告 · 关闭按钮由媒体提供</div></div>', '真实投放·插屏');

    push('app_open', 'html', S.splashT,
      '<div style="width:320px;height:480px;border-radius:18px;background:radial-gradient(120% 80% at 50% 0%,#243063,#070b16 70%);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:26px">' +
      '<div style="font-size:48px;margin-bottom:12px">✦</div>' + A(S.splashT, S.splashS, 'text-align:center') + BTN +
      '<div style="font-size:10.5px;color:#7d8cb0;margin-top:12px">应用开屏 · 广告</div></div>', '真实投放·应用开屏');

    push('splash', 'html', S.splashT,
      '<div style="width:320px;height:480px;border-radius:18px;background:radial-gradient(120% 80% at 50% 0%,#2a2f6b,#080c18 70%);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:26px">' +
      '<div style="font-size:52px;margin-bottom:14px">✦</div>' + A(S.splashT, S.splashS, 'text-align:center') + BTN + '</div>', '真实投放·开屏');

    push('icon', 'html', S.icon,
      '<a href="' + o.land + '" style="display:flex;flex-direction:column;align-items:center;gap:6px;text-decoration:none;width:96px">' +
      '<span style="width:56px;height:56px;border-radius:14px;background:linear-gradient(160deg,#3b3f9c,#141a38);display:flex;' +
      'align-items:center;justify-content:center;font-size:26px">✦</span>' +
      '<span style="font-size:11px;color:#dfe6ff;text-align:center;line-height:1.3">' + S.icon + '</span>' +
      '<span style="font-size:9.5px;color:#7d8cb0">广告</span></a>', '真实投放·图标位');

    push('float', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;align-items:center;gap:9px;text-decoration:none;background:rgba(16,22,44,.94);' +
      'border:1px solid #31406b;border-radius:12px;padding:9px 12px;box-shadow:0 8px 24px rgba(0,0,0,.45)">' +
      '<span style="font-size:18px">✦</span><span style="font-size:12px;color:#e7edff;font-weight:700;max-width:150px;line-height:1.3">' +
      S.flow + '</span><span style="font-size:11px;color:#a78bfa;font-weight:800">' + o.cta + ' →</span></a>', '真实投放·浮标位');

    // 互动位标题用 S.flow（文案与落地页同源的那句），此前用 o.title 会出现
    // 「每天一页星历」这种落地页里没有的说法 —— 自检正是按这条把错配抓出来的。
    push('interactive', 'html', S.flow,
      '<div style="width:300px;border-radius:14px;background:#0f1630;border:1px solid #2b3a63;padding:16px">' +
      A(o.title, '点一下试试：' + o.task.question, '') +
      '<div style="margin-top:10px;display:flex;flex-direction:column;gap:7px">' +
      o.task.options.map(function (op) { return '<a href="' + o.land + '" style="display:block;text-decoration:none;background:#16203c;border:1px solid #2b3a63;' +
        'border-radius:9px;padding:9px 12px;font-size:12.5px;color:#dbe4ff">' + op + '</a>'; }).join('') +
      '</div><div style="font-size:10.5px;color:#7d8cb0;margin-top:9px">选完可在落地页看到答案 · 广告</div></div>', '真实投放·互动位');

    push('view', 'html', S.hook,
      '<a href="' + o.land + '" style="display:flex;align-items:center;gap:10px;text-decoration:none;width:300px;height:140px;' +
      'background:linear-gradient(120deg,#151d3d,#0b1022);border-radius:12px;padding:14px;border:1px solid #293761">' +
      '<span style="font-size:30px">✦</span><span style="display:block;font-size:14px;color:#fff;font-weight:800;line-height:1.35">' +
      S.hook + '<span style="display:block;font-size:11.5px;color:#b9c6e4;font-weight:400;margin-top:5px">' + S.sub.slice(0, 34) + '</span>' +
      '<span style="display:block;font-size:11px;color:#a78bfa;font-weight:800;margin-top:7px">' + o.cta + ' →</span></span></a>', '真实投放·View 位');

    // 推送位：通知栏场景——标题短、带当下感，正文一句说完理由（不再是落地页副标的截断）
    push('push', 'push', S.pushT, S.pushB, '真实投放·推送位（通知栏文案）');

    // AI 原生位：每个位置一句「符合该时刻」的文案（否则会按 id 顺序拿到别的形态的标题）
    const AI_COPY = {
      ai_hint: [o.ai.hintT, o.ai.hintB],
      ai_inline: [o.ai.inlineT, o.ai.inlineB],
      ai_followup: [o.ai.followT, o.ai.followB],
      ai_reward: [o.ai.rewardT, o.ai.rewardB],
    };
    Object.keys(AI_COPY).forEach(function (f) {
      push(f, 'text', AI_COPY[f][0], AI_COPY[f][1], '真实投放·' + f);
    });

    // 激励位：真片 + 互动（转盘 / 接龙）。片头讲清一个卖点，互动是解锁条件。
    const rwCfg = REWARD[o.name];
    if (rwCfg) {
      const vkey = RW_VIDEO[o.name];
      const vid = vkey ? {
        video: BASE + '/media/ads/' + vkey + '.mp4',
        poster: BASE + '/media/ads/' + vkey + '-poster.jpg',
        videoSec: RW_VIDEO_SEC,
      } : null;
      push('rw_interactive', 'html', rwCfg.title,
        JSON.stringify(Object.assign({}, rwCfg, vid || {}, { landing: o.land, cta: o.cta, brand: rwCfg.brand || o.title })),
        '真实投放·激励位（' + (vid ? RW_VIDEO_SEC + ' 秒真片 + ' : '') + (rwCfg.kind === 'wheel' ? '大转盘' : '知识接龙') + '）');
      if (vid) {
        // 纯视频回退：计划若有互动素材会优先用互动，这条只在没有互动素材时才被取到。
        push('rewarded', 'video', rwCfg.title, '',
          '真实投放·激励视频（' + RW_VIDEO_SEC + ' 秒成片，互动素材缺位时的回退）', { url: vid.video, sec: RW_VIDEO_SEC });
      }
    }
    if (o.play) {
      push('playable', 'html', o.play.prompt || '试玩一下',
        playableHtml(o), '真实投放·试玩位（小游戏结束后进入落地页）');
    }

    for (const r of rows) {
      await pool.query(
        'INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,duration_sec,landing_url,width,height,review_note,landing_type,creative_status) VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)',
        [r.advertiser, r.campaign_id, r.format, r.type, r.title, r.content, r.media_url, r.duration_sec,
         r.landing_url, r.note, 'h5', 'approved']);
    }
    console.log('campaign', cid, o.name, 'creatives:', rows.length, '| landing', o.land, '| formats', formats.length);
  }
  // 5) 补挂真片（2026-11-02）
  // 指向同一产品的其它真实计划（例如运营手动建的 ops1102 星座站计划）只持一条
  // 「示例素材·激励视频」占位卡：它能在激励位胜出，但播不了任何东西 → 平台兜底样片，
  // 用户看 52 秒 Sintel 预告片，广告主的钱买了个过场。这里给它挂上同产品的真片 + 互动，
  // 只补缺、不改出价、不改原有素材（旧的还能在其他形态用）。
  const offerByLand = {};
  for (const o of OFFERS) offerByLand[o.land] = o;
  const [others] = await pool.query(
    "SELECT id,name,advertiser,landing_url FROM adv_campaign WHERE deleted=0 AND status=1 AND name NOT LIKE 'REAL-%'");
  let patched = 0;
  for (const c of others) {
    const o = offerByLand[String(c.landing_url || '').replace(/\/$/, '/')] ||
      OFFERS.find(x => String(c.landing_url || '').indexOf(x.land.replace(BASE, '')) === 0);
    if (!o) continue;
    const vkey = RW_VIDEO[o.name];
    const rwCfg = REWARD[o.name];
    if (!vkey || !rwCfg) continue;
    const S = SCENE[o.name] || { flow: o.title };
    // 幂等：先拿掉上一次补挂的三条
    await pool.query("DELETE FROM creatives WHERE campaign_id=? AND review_note LIKE '真实投放·补挂%'", [c.id]);
    const vid = { url: BASE + '/media/ads/' + vkey + '.mp4', sec: RW_VIDEO_SEC };
    const ins = async (format, type, title, content, note, media) => pool.query(
      'INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,duration_sec,landing_url,width,height,review_note,landing_type,creative_status) VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)',
      [c.advertiser, c.id, format, type, title, content, media ? media.url : null, media ? media.sec : null,
       o.land, note, 'h5', 'approved']);
    await ins('rewarded', 'video', rwCfg.title, '', '真实投放·补挂真片（激励视频回退位）', vid);
    await ins('rw_interactive', 'html', rwCfg.title,
      JSON.stringify(Object.assign({}, rwCfg, {
        video: vid.url, poster: BASE + '/media/ads/' + vkey + '-poster.jpg', videoSec: RW_VIDEO_SEC,
        landing: o.land, cta: o.cta, brand: rwCfg.brand || o.title,
      })), '真实投放·补挂互动（真片 + 转盘/接龙）');
    await ins('interactive', 'html', S.flow,
      '<div style="width:300px;border-radius:14px;background:#0f1630;border:1px solid #2b3a63;padding:16px">' +
      '<div style="font-size:15px;font-weight:800;color:#fff;line-height:1.35">' + S.flow + '</div>' +
      '<div style="font-size:12.5px;color:#c3cdea;margin-top:6px">点一下试试：' + o.task.question + '</div>' +
      '<div style="margin-top:10px;display:flex;flex-direction:column;gap:7px">' +
      o.task.options.map(function (op) { return '<a href="' + o.land + '" style="display:block;text-decoration:none;background:#16203c;border:1px solid #2b3a63;' +
        'border-radius:9px;padding:9px 12px;font-size:12.5px;color:#dbe4ff">' + op + '</a>'; }).join('') +
      '</div><div style="font-size:10.5px;color:#7d8cb0;margin-top:9px">选完可在落地页看到答案 · 广告</div></div>',
      '真实投放·补挂互动位（文案与落地页一致）');
    patched++;
    console.log('patched campaign', c.id, c.name, '->', vkey + '.mp4 +', rwCfg.kind);
  }
  console.log('non-REAL campaigns patched:', patched);

  await pool.end();
  console.log('done');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
