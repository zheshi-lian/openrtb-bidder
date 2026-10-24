'use strict';
// ai_growth.js —— P2：意图匹配产品化 + 创意工坊；P3：MVP 验证沙箱
// ──────────────────────────────────────────────────────────────────────────
// 【P2-8 意图匹配】平台已有 /api/intent-match 基础设施。对 AI 应用这是降维打击：
//   传统广告只能猜用户可能想要什么，AI 应用直接知道用户此刻在解决什么问题。
//   产品化 = 把"意图 → 候选"做成可查询的推荐位，而不是只在竞价里用。
//
// 【P2-9 创意工坊】AI 广告主的痛点不是"不会设计"，是：
//   ① 品类变化极快，素材生命周期天级 → 要批量变体做 A/B
//   ② AI 应用宣传最容易踩夸大 → 要合规预审
//   ⚠ LLM 生成必须离线异步，绝不进竞价热路径（tmax 100ms 装不下）。
//
// 【2026-10-22 扩展】批量变体从"12 条同质文案"升级为「垂类 × 角度 × 钩子」结构化备料：
//   - VERTICALS：10 个垂类的角度/文案/视觉/定向模板（星座/情感/财富/工具/游戏/电商/教育/健康/旅游/摄影）
//   - buildBatchPlan()：一次产出可直接配图、入库、建计划的结构化条目（含 image_prompt / targeting / compliance）
//   - makeVariants()：保留旧签名（title/body/problem），新增 vertical/angles/hooks 参数
//   这样"批量变体"和"垂类模板"不再是两块孤立的 demo，而是同一条生产流水线的两端。
//
// 【P3-10 MVP 沙箱】用真实竞价数据验证"某个 AI 应用想法值不值得做"。
//   前置：App 覆盖度闸门。未达标时明确返回 unavailable，不给空壳。

const FORBIDDEN_CLAIMS = [
  ['最好', '第一', '唯一', '顶级', '最强', 'best', '#1', 'number one'],
  // 补"最低/最便宜"这一类：广告法里它和"最好/第一"同属绝对化用语，但词表原先漏了，
  // 实测"限时特价 全网最低"能通过预审（passed=true）—— 这是覆盖缺口不是设计。
  ['最低', '最便宜', '最低价', '全网最低', '史上最', '行业最', 'cheapest', 'lowest price'],
  ['保证', '100%', '必定', '绝对', 'guarantee', 'guaranteed'],
  ['永久免费', '终身', 'forever free', 'lifetime'],
  ['立即见效', '秒杀', 'instant', 'overnight'],
];
const REQUIRED_DISCLOSURE = ['广告', '推广', '赞助', 'ad', 'sponsored'];

// ── 钩子：同一角度用不同心理入口表达，天然产出可 A/B 的差异 ──
const HOOKS = [
  { key: 'curiosity', label: '好奇缺口' },
  { key: 'pain', label: '痛点直击' },
  { key: 'benefit', label: '利益前置' },
  { key: 'social', label: '社会证明' },
  { key: 'urgency', label: '紧迫感' },
  { key: 'identity', label: '身份认同' },
];

// ── 垂类模板库 ──────────────────────────────────────────────────────────────
// 每个垂类：angles（内容角度）+ titles/subs（可直接投放的文案）+ visual/styles（配图方向）
// + ctas + targeting（建计划时的定向建议）。文案均为"可证实"表述，避开绝对化用语。
const VERTICALS = {
  astrology: {
    label: '星座 / 运势',
    category: 'lifestyle',
    audience: ['18-34 岁为主', '对星座 / 塔罗 / 占卜感兴趣', '夜间活跃'],
    visual: '深紫星空、星轨、塔罗牌、金色光晕、神秘氛围',
    styles: ['mystic_star', 'minimal_line', 'cyber_mystic'],
    ctas: ['立即测测', '查看我的运势', '免费解析', '看看结果'],
    targeting: { interest_target: 'astrology,horoscope,tarot', device_type: 'mobile' },
    angles: [
      { key: 'fortune', label: '今日运势',
        titles: ['今天的运势，可能和你想的不一样', '你的今日运势已更新，30 秒看懂', '今天适合做什么？星盘给了答案'],
        subs: ['输入生日，AI 结合星盘给出今日机遇与提醒', '不用付费，30 秒生成你的今日运势'] },
      { key: 'match', label: '星座配对',
        titles: ['你和 TA 的星座，到底合不合？', '这段关系值不值得继续？看星盘', '你们的匹配度，可能被星座说中了'],
        subs: ['输入双方生日，查看匹配度与相处建议', 'AI 解析你们的合拍点与摩擦点'] },
      { key: 'career', label: '事业运',
        titles: ['最近事业卡住了？也许星盘早有提示', '你的下一次事业转机，在什么时候', '事业运上升期，你抓住了吗'],
        subs: ['AI 结合星盘给出事业节奏与行动建议', '看看你的事业转折点在哪个月'] },
      { key: 'wealth', label: '财运',
        titles: ['最近的财运，藏在哪个方向？', '你的财运窗口，可能就在这几天', '为什么努力了，钱还是留不住'],
        subs: ['从星盘看你近期的财运机会与风险', 'AI 给出你的财运节奏与提醒'] },
      { key: 'personality', label: '性格解析',
        titles: ['你的隐藏性格，可能连你自己都不知道', '星座没告诉你的那一面', '别人眼中的你，和你以为的不一样'],
        subs: ['AI 深度解析你的性格优势与盲区', '30 秒看懂你的天赋与卡点'] },
    ],
  },

  relationship: {
    label: '情感 / 婚恋',
    category: 'lifestyle',
    audience: ['22-40 岁', '关注亲密关系 / 脱单 / 挽回', '晚间与周末活跃'],
    visual: '柔和暖光、双人剪影、手写信、城市夜景',
    styles: ['warm_glow', 'minimal_line', 'film_grain'],
    ctas: ['免费测评', '看看我的结果', '立即开始', '获取建议'],
    targeting: { interest_target: 'relationship,dating,marriage', device_type: 'mobile' },
    angles: [
      { key: 'single', label: '脱单',
        titles: ['为什么你条件不差，却一直单身', '脱单难，可能不是你的问题', '你的下一段关系，会在什么时候出现'],
        subs: ['AI 从沟通模式分析你的脱单卡点', '10 道题看懂你的亲密关系模式'] },
      { key: 'repair', label: '关系修复',
        titles: ['吵架后，先别急着说分手', '他为什么越来越不愿沟通', '关系变冷，往往从这句话开始'],
        subs: ['AI 帮你拆解冲突背后的真实需求', '给出 3 个可执行的沟通动作'] },
      { key: 'communication', label: '沟通',
        titles: ['你一开口，他就沉默？', '好好说话，比讲道理更有用', '为什么越解释，对方越远离'],
        subs: ['用 AI 练习一次不伤人的表达', '找到你们都能听进去的说法'] },
      { key: 'growth', label: '自我成长',
        titles: ['在关系里，你总是委屈自己的那个人吗', '先看见自己，再进入关系', '你值得被好好对待'],
        subs: ['AI 帮你识别讨好型沟通模式', '从今天开始，练习表达需求'] },
    ],
  },

  wealth: {
    label: '财富 / 理财',
    category: 'finance',
    audience: ['25-45 岁', '关注理财 / 副业 / 省钱', '工作日午休与晚间活跃'],
    visual: '深蓝与金色、增长曲线、硬币光影、简洁图表',
    styles: ['deep_gold', 'minimal_line', 'data_grid'],
    ctas: ['免费测算', '查看方案', '立即了解', '领取清单'],
    targeting: { interest_target: 'personal finance,investing,saving', device_type: 'mobile' },
    angles: [
      { key: 'saving', label: '省钱',
        titles: ['每月工资不少，却总是存不下', '这 5 个隐形支出，正在吃掉你的钱', '不是赚得少，是漏得多'],
        subs: ['AI 帮你找出可优化的日常支出', '3 分钟生成你的省钱清单'] },
      { key: 'side', label: '副业',
        titles: ['下班后的 2 小时，还能做什么', '适合普通人的副业，先避开这 3 个坑', '副业没起色，可能方向就错了'],
        subs: ['按你的时间与技能匹配副业方向', '先做小验证，再决定要不要投入'] },
      { key: 'invest', label: '理财入门',
        titles: ['理财第一步，不是急着买产品', '看不懂的收益，先别碰', '你的钱，适合放在哪里'],
        subs: ['先搞清楚风险承受力，再谈配置', '用 6 个问题理清你的理财起点'] },
      { key: 'plan', label: '家庭财务',
        titles: ['一个家庭的底气，藏在现金流里', '先算清这笔账，再谈未来规划', '收入不稳定，更要留好这条底线'],
        subs: ['AI 帮你梳理家庭收支与应急金', '给出可执行的 3 步计划'] },
    ],
  },

  tools: {
    label: '工具 / 效率',
    category: 'productivity',
    audience: ['20-40 岁', '知识工作者 / 学生 / 自由职业', '工作日高频'],
    visual: '干净留白、蓝紫渐变、界面截取、流畅线条',
    styles: ['clean_gradient', 'minimal_line', 'ui_mock'],
    ctas: ['免费试用', '立即体验', '查看功能', '开始使用'],
    targeting: { interest_target: 'productivity,software,ai tools', device_type: 'mobile,desktop' },
    angles: [
      { key: 'save_time', label: '省时间',
        titles: ['每天省下 1 小时，靠的不是自律', '这件事，本来不该占用你一上午', '把重复劳动交给工具'],
        subs: ['一键完成重复步骤，专注真正重要的事', '免费试用，看看能省下多少时间'] },
      { key: 'focus', label: '专注',
        titles: ['信息太多，注意力被切碎了', '不是你不专注，是工具不对', '把杂事收进一个地方'],
        subs: ['统一收集、自动整理，减少切换成本', '从今天开始，找回整块时间'] },
      { key: 'collab', label: '协作',
        titles: ['协作最怕的，是信息不同步', '别再在群里翻半小时文件', '让每个人看到同一份进度'],
        subs: ['共享进度与版本，减少来回确认', '团队免费试用'] },
      { key: 'ai', label: 'AI 提效',
        titles: ['AI 不是替你思考，是替你动手', '把初稿交给 AI，把判断留给自己', '同样的工作，换一种完成方式'],
        subs: ['从草稿到成稿，缩短一半时间', '立即体验 AI 工作流'] },
    ],
  },

  game: {
    label: '游戏 / 应用',
    category: 'game',
    audience: ['16-35 岁', '休闲 / 中度游戏玩家', '晚间与周末活跃'],
    visual: '高饱和色彩、角色特写、动效光效、关卡场景',
    styles: ['vivid_arcade', 'cyber_mystic', 'comic_panel'],
    ctas: ['立即下载', '马上开玩', '领取福利', '开始游戏'],
    targeting: { interest_target: 'mobile games,casual games,puzzle', device_type: 'mobile' },
    angles: [
      { key: 'hook', label: '玩法钩子',
        titles: ['看起来简单，玩起来停不下来', '这一关，90% 的人第一次都过不了', '点一下，就知道为什么上头'],
        subs: ['3 分钟一局，随时开玩', '现在下载，领取新手礼包'] },
      { key: 'reward', label: '福利',
        titles: ['登录就送，先到先得', '新玩家专属福利，别错过', '开局多一份资源，体验完全不同'],
        subs: ['下载即可领取，限时活动', '福利直接到账，无需额外操作'] },
      { key: 'challenge', label: '挑战',
        titles: ['敢不敢来挑战这一关', '你的记录，能排到第几', '越玩越难的关卡，才够味'],
        subs: ['全球玩家同场竞技', '看看你能坚持到第几关'] },
      { key: 'story', label: '剧情',
        titles: ['这个故事，从一个选择开始', '你的每个决定，都会改变结局', '玩到最后，才看懂开头'],
        subs: ['沉浸式剧情，多结局体验', '现在开始你的第一段旅程'] },
    ],
  },

  ecommerce: {
    label: '电商 / 购物',
    category: 'ecommerce',
    audience: ['20-45 岁', '价格敏感 / 品质导向', '午休与晚间活跃'],
    visual: '产品特写、柔和棚拍光、干净背景、质感细节',
    styles: ['studio_clean', 'warm_lifestyle', 'bold_promo'],
    ctas: ['立即选购', '查看详情', '领取优惠', '马上抢'],
    targeting: { interest_target: 'shopping,ecommerce,deals', device_type: 'mobile' },
    angles: [
      { key: 'deal', label: '优惠',
        titles: ['这次的价格，值得入手', '同价位里，它更耐用', '先领券，再下单'],
        subs: ['限时优惠，售完即止', '下单立减，支持无理由退换'] },
      { key: 'quality', label: '品质',
        titles: ['看得见的细节，才经得起用', '便宜不是唯一标准', '用过之后，才知道差别'],
        subs: ['材质与工艺实拍展示', '支持验货，售后有保障'] },
      { key: 'scenario', label: '场景',
        titles: ['这个场景，正需要它', '让日常顺手一点', '小改变，体验大不同'],
        subs: ['为真实使用场景设计', '看看别人怎么用'] },
      { key: 'review', label: '口碑',
        titles: ['买过的人，是这样说的', '复购率高，不是没有原因', '评论区比详情页更真实'],
        subs: ['真实用户评价汇总', '先看口碑，再做决定'] },
    ],
  },

  education: {
    label: '教育 / 学习',
    category: 'education',
    audience: ['18-40 岁', '学生 / 职场提升 / 家长', '晚间与周末活跃'],
    visual: '书桌暖光、笔记特写、进度条、清爽蓝绿',
    styles: ['clean_study', 'warm_glow', 'minimal_line'],
    ctas: ['免费试学', '领取资料', '开始学习', '查看课程'],
    targeting: { interest_target: 'education,online learning,career', device_type: 'mobile,desktop' },
    angles: [
      { key: 'skill', label: '技能提升',
        titles: ['学了很多，还是不会用？', '把知识变成能力的那一步', '缺的不是努力，是练习路径'],
        subs: ['按目标拆解学习路径，边学边练', '免费领取入门资料'] },
      { key: 'exam', label: '考试',
        titles: ['备考最怕的，是方向错了', '同样的时间，为什么差距这么大', '把高频考点先吃透'],
        subs: ['高频考点 + 错题复盘，少走弯路', '领取备考清单'] },
      { key: 'career', label: '职场',
        titles: ['想转行，先补哪块能力', '简历投不出去，问题可能不在简历', '职场进阶，需要可展示的作品'],
        subs: ['按岗位要求倒推学习计划', '看看适合你的方向'] },
      { key: 'habit', label: '学习习惯',
        titles: ['坚持不下来，不全是意志力问题', '每天 20 分钟，也能看见变化', '先降低开始的门槛'],
        subs: ['用短任务建立学习节奏', '从今天的第一节开始'] },
    ],
  },

  health: {
    label: '健康 / 养生',
    category: 'health',
    audience: ['25-50 岁', '久坐 / 睡眠 / 体重管理', '晨间与睡前活跃'],
    visual: '自然光、绿植、柔和肤色、干净留白',
    styles: ['soft_nature', 'clean_wellness', 'minimal_line'],
    ctas: ['免费评估', '查看方案', '开始改善', '领取计划'],
    targeting: { interest_target: 'health,fitness,wellness,sleep', device_type: 'mobile' },
    angles: [
      { key: 'sleep', label: '睡眠',
        titles: ['睡够 8 小时，还是累？', '问题可能不在时长', '睡前这 30 分钟，很关键'],
        subs: ['从作息与习惯找出影响睡眠的因素', '生成你的睡眠改善清单'] },
      { key: 'posture', label: '久坐',
        titles: ['久坐之后，身体会先发出信号', '腰酸背痛，不一定要忍', '每天 10 分钟，缓解久坐负担'],
        subs: ['针对久坐场景的简单动作', '跟着做，无需器械'] },
      { key: 'weight', label: '体重管理',
        titles: ['减不下来，可能方法太用力', '先别急着节食', '可持续，比快速更重要'],
        subs: ['按你的生活节奏制定计划', '不极端，也能慢慢看到变化'] },
      { key: 'habit', label: '习惯',
        titles: ['健康不是冲刺，是每天一点点', '从一个容易坚持的小习惯开始', '别等身体提醒，才想起照顾自己'],
        subs: ['每天 1 个小任务，21 天建立节奏', '免费领取习惯计划'] },
    ],
  },

  travel: {
    label: '旅游 / 出行',
    category: 'travel',
    audience: ['22-45 岁', '周末游 / 亲子 / 出境', '节假日前活跃'],
    visual: '开阔风景、自然光、目的地特写、清爽天空',
    styles: ['bright_scenery', 'film_grain', 'minimal_line'],
    ctas: ['查看攻略', '立即预订', '领取路线', '开始规划'],
    targeting: { interest_target: 'travel,hotels,flights', device_type: 'mobile' },
    angles: [
      { key: 'weekend', label: '周末游',
        titles: ['周末两天，也能走得很远', '不用请假，也能换个心情', '周边这 3 个地方，人少景好'],
        subs: ['按出发地生成周末路线', '含交通与时间安排'] },
      { key: 'budget', label: '省钱出行',
        titles: ['同样的行程，为什么别人更省', '先看这份预算清单', '把钱花在体验上'],
        subs: ['拆解交通 / 住宿 / 门票成本', '领取省钱路线'] },
      { key: 'family', label: '亲子',
        titles: ['带孩子出门，最怕安排太满', '亲子游，节奏比景点重要', '这份路线，孩子和大人都轻松'],
        subs: ['按孩子年龄推荐节奏', '含休息点与备选方案'] },
      { key: 'abroad', label: '出境',
        titles: ['第一次出境，先搞清这几件事', '行前准备做对，旅途省心一半', '别把时间浪费在排队上'],
        subs: ['签证 / 网络 / 支付一次说清', '领取行前清单'] },
    ],
  },

  photo: {
    label: '摄影 / 修图',
    category: 'photo',
    audience: ['18-35 岁', '拍照 / 修图 / 社交分享', '周末与晚间活跃'],
    visual: '前后对比、自然光人像、胶片质感、细节特写',
    styles: ['film_grain', 'clean_portrait', 'bold_before_after'],
    ctas: ['免费试用', '立即修图', '查看效果', '开始创作'],
    targeting: { interest_target: 'photography,photo editing,selfie', device_type: 'mobile' },
    angles: [
      { key: 'portrait', label: '人像',
        titles: ['不用会参数，也能拍好人像', '光线不够，也能救回来', '一张照片，差的是这一步'],
        subs: ['自动识别人像并优化光影', '前后对比，一眼看到差别'] },
      { key: 'retouch', label: '修图',
        titles: ['修图最怕的，是修得不像自己', '自然一点，反而更耐看', '细节到位，质感就出来了'],
        subs: ['保留皮肤质感的自然修饰', '一键完成，支持手动微调'] },
      { key: 'style', label: '风格',
        titles: ['同一张照片，换一种风格', '找到适合你的色调', '不用套滤镜，也能有氛围'],
        subs: ['多种风格一键切换', '支持保存自己的预设'] },
      { key: 'share', label: '分享',
        titles: ['发出去之前，再检查一遍', '让照片在信息流里更抓眼', '尺寸和构图，也有讲究'],
        subs: ['按平台自动适配尺寸', '导出高清原图'] },
    ],
  },
};

const VERTICAL_ALIASES = {
  '星座': 'astrology', '运势': 'astrology', '占星': 'astrology', '塔罗': 'astrology',
  '情感': 'relationship', '婚恋': 'relationship', '恋爱': 'relationship',
  '财富': 'wealth', '理财': 'wealth', '金融': 'wealth', '副业': 'wealth',
  '工具': 'tools', '效率': 'tools', 'saas': 'tools',
  '游戏': 'game', '手游': 'game',
  '电商': 'ecommerce', '购物': 'ecommerce', '零售': 'ecommerce',
  '教育': 'education', '学习': 'education', '课程': 'education',
  '健康': 'health', '养生': 'health', '健身': 'health',
  '旅游': 'travel', '出行': 'travel', '旅行': 'travel',
  '摄影': 'photo', '修图': 'photo', '拍照': 'photo',
};

function resolveVertical(key) {
  const k = String(key || '').trim();
  if (VERTICALS[k]) return Object.assign({ key: k }, VERTICALS[k]);
  const alias = VERTICAL_ALIASES[k];
  if (alias && VERTICALS[alias]) return Object.assign({ key: alias }, VERTICALS[alias]);
  // 未命中：用通用兜底，保证任何输入都能产出可用结构
  return Object.assign({ key: 'generic' }, {
    label: k || '通用',
    category: '',
    audience: ['目标用户'],
    visual: '干净背景、产品特写、清晰卖点',
    styles: ['clean_gradient', 'minimal_line'],
    ctas: ['立即了解', '查看详情', '免费试用', '马上开始'],
    targeting: {},
    angles: [
      { key: 'benefit', label: '核心卖点',
        titles: ['把最重要的事，说清楚', '为什么值得试一试', '一个更省心的选择'],
        subs: ['用一句话讲清价值', '现在了解，看看是否适合你'] },
      { key: 'pain', label: '痛点',
        titles: ['这个问题，困扰你多久了', '别再为它反复折腾', '换一种更简单的做法'],
        subs: ['针对真实场景给出解法', '先小范围试试，再决定'] },
      { key: 'proof', label: '口碑',
        titles: ['用过的人，怎么说', '真实体验，比介绍更有说服力', '看看他们为什么留下'],
        subs: ['汇总真实反馈', '了解后再做决定'] },
      { key: 'action', label: '行动',
        titles: ['现在开始，第一步很简单', '从一个小动作开始改变', '别想太多，先试试'],
        subs: ['无需复杂准备', '几分钟即可上手'] },
    ],
  });
}

function listVerticals() {
  return Object.keys(VERTICALS).map(function (k) {
    const v = VERTICALS[k];
    return {
      key: k, label: v.label, category: v.category, audience: v.audience,
      styles: v.styles, ctas: v.ctas, targeting: v.targeting,
      angles: v.angles.map(function (a) { return { key: a.key, label: a.label }; }),
    };
  });
}

// ── P2-9：批量变体生成（纯规则，无外部依赖，可离线跑）──
// 兼容旧签名：makeVariants({title, body, problem, cta}, {count})
// 新增：makeVariants({vertical, product, brand, angles, hooks}, {count}) → 结构化条目
function makeVariants(base, opts = {}) {
  const b = base || {};
  const count = Math.max(1, Math.min(50, Number(opts.count || b.count || 12) || 12));
  if (b.vertical) {
    const plan = buildBatchPlan({
      vertical: b.vertical, product: b.product || b.title || '', brand: b.brand || '',
      goal: b.goal || '', count, angles: b.angles, hooks: b.hooks, formats: b.formats, landing_url: b.landing_url || '',
    });
    return plan.map(function (v) {
      return {
        id: v.id, title: v.title, body: v.body, subtitle: v.subtitle, cta: v.cta,
        hook: v.hook_label, angle: v.angle_label, style: v.style,
        vertical: v.vertical, image_prompt: v.image_prompt, compliance: v.compliance,
      };
    });
  }
  const title = String(b.title || '').trim();
  const body = String(b.body || '').trim();
  const cta = String(b.cta || '查看详情').trim();
  if (!title && !body) return [];
  const problem = String(b.problem || '').trim();
  const selling = String(b.sellingPoint || '').trim();
  const titles = [
    title,
    title + '｜' + cta,
    problem ? ('想解决' + problem + '？试试 ' + title) : ('为什么越来越多人选择 ' + title),
    title + ' —— ' + (selling || '更省心的选择'),
    problem ? (problem + '的新解法：' + title) : ('从今天开始，换一种方式'),
    '别再为' + (problem || '这件事') + '反复折腾了',
    title + '，现在开始也不晚',
    '真正用过的人，才知道差别',
  ].filter(Boolean);
  const ctas = [cta, '免费试用', '立即体验', '了解更多', '马上开始', '查看方案'];
  const bodies = [
    body,
    body ? body + ' 已服务多位用户。' : '',
    (selling ? selling + '。' : '') + body,
    body ? body.replace(/。$/, '') + '，无需复杂配置。' : '',
    body ? body + ' 现在开始，几分钟即可上手。' : '',
  ].filter(Boolean);
  const out = [];
  for (let i = 0; i < count; i++) {
    const hook = HOOKS[i % HOOKS.length];
    out.push({
      id: 'v' + (i + 1),
      title: titles[i % titles.length],
      body: bodies.length ? bodies[Math.floor(i / titles.length) % bodies.length] : '',
      cta: ctas[i % ctas.length],
      hook: hook.label, angle: '',
      compliance: complianceCheck((titles[i % titles.length] || '') + ' ' + (bodies[0] || '') + ' ' + ctas[i % ctas.length]),
    });
  }
  return out;
}

// ── 批量生产计划：垂类 × 角度 × 钩子 → 可直接配图 / 入库 / 建计划的结构化条目 ──
function buildBatchPlan(opts = {}) {
  const v = resolveVertical(opts.vertical || 'astrology');
  const product = String(opts.product || '').trim();
  const brand = String(opts.brand || '').trim();
  const landing_url = String(opts.landing_url || '').trim();
  const count = Math.max(1, Math.min(50, Number(opts.count) || 12));
  // 版式配额（例：12 原生图文 + 3 激励视频脚本）：显式配额优先于"按数量轮转"。
  const quotas = (opts.formats && typeof opts.formats === 'object') ? {
    native: Math.max(0, Math.min(50, Number(opts.formats.native) || 0)),
    banner: Math.max(0, Math.min(50, Number(opts.formats.banner) || 0)),
    rewarded: Math.max(0, Math.min(50, Number(opts.formats.rewarded) || 0)),
  } : null;
  const formatSeq = [];
  if (quotas) {
    ['native', 'banner', 'rewarded'].forEach(function (f) {
      for (let i = 0; i < quotas[f] && formatSeq.length < 50; i++) formatSeq.push(f);
    });
  }
  const total = formatSeq.length ? formatSeq.length : count;
  const wantAngles = Array.isArray(opts.angles) ? opts.angles.map(String) : [];
  const wantHooks = Array.isArray(opts.hooks) ? opts.hooks.map(String) : [];
  let angles = v.angles;
  if (wantAngles.length) {
    const f = v.angles.filter(function (a) { return wantAngles.indexOf(a.key) >= 0; });
    if (f.length) angles = f;
  }
  let hooks = HOOKS;
  if (wantHooks.length) {
    const f = HOOKS.filter(function (h) { return wantHooks.indexOf(h.key) >= 0; });
    if (f.length) hooks = f;
  }
  const out = [];
  for (let i = 0; i < total; i++) {
    const a = angles[i % angles.length];
    const h = hooks[i % hooks.length];
    const title = String(a.titles[i % a.titles.length] || '')
      .replace(/\{product\}/g, product || '它').replace(/\{brand\}/g, brand || '');
    const sub = String(a.subs[i % a.subs.length] || '')
      .replace(/\{product\}/g, product || '它').replace(/\{brand\}/g, brand || '');
    const cta = v.ctas[i % v.ctas.length];
    const style = v.styles[i % v.styles.length];
    const body = (product ? (product + ' · ') : '') + sub;
    out.push({
      id: 'v' + (i + 1),
      vertical: v.key,
      vertical_label: v.label,
      angle: a.key,
      angle_label: a.label,
      hook: h.key,
      hook_label: h.label,
      title: title,
      subtitle: sub,
      body: body,
      cta: cta,
      style: style,
      format: formatSeq.length ? formatSeq[i] : (i % 3 === 0 ? 'native' : (i % 3 === 1 ? 'banner' : 'rewarded')),
      image_prompt: v.visual + '；主题：' + a.label + (product ? ('；' + product) : '') + '；高质量广告主图，构图简洁，无文字',
      targeting: v.targeting || {},
      brand: brand,
      product: product,
      landing_url: landing_url,
      compliance: complianceCheck(title + ' ' + body + ' ' + cta),
    });
  }
  return out;
}

// ── 多语言兜底：LLM 不可用时的常用 CTA 字典（至少让已知词条可用）──
const I18N_CTA = {
  'en-US': { '立即下载': 'Download now', '立即体验': 'Try it now', '免费试用': 'Try for free', '查看详情': 'Learn more', '立即测测': 'Take the test', '查看我的运势': 'See my horoscope', '免费解析': 'Free reading', '看看结果': 'See result', '立即了解': 'Learn more', '查看方案': 'See plans', '马上开始': 'Start now', '领取福利': 'Claim reward', '立即选购': 'Shop now', '开始学习': 'Start learning', '免费评估': 'Free assessment' },
  'ja-JP': { '立即下载': '今すぐダウンロード', '立即体验': '今すぐ試す', '免费试用': '無料で試す', '查看详情': '詳細を見る', '立即测测': '今すぐ診断', '查看我的运势': '運勢を見る', '免费解析': '無料鑑定', '看看结果': '結果を見る', '立即了解': '詳しく見る', '查看方案': 'プランを見る', '马上开始': '今すぐ始める', '领取福利': '特典を受け取る', '立即选购': '今すぐ購入', '开始学习': '学習を始める', '免费评估': '無料診断' },
  'ko-KR': { '立即下载': '지금 다운로드', '立即体验': '지금 체험', '免费试用': '무료로 사용', '查看详情': '자세히 보기', '立即测测': '지금 테스트', '查看我的运势': '운세 보기', '免费解析': '무료 분석', '看看结果': '결과 보기', '立即了解': '자세히 알아보기', '查看方案': '플랜 보기', '马上开始': '지금 시작', '领取福利': '혜택 받기', '立即选购': '지금 구매', '开始学习': '학습 시작', '免费评估': '무료 진단' },
  'es-ES': { '立即下载': 'Descargar ahora', '立即体验': 'Probar ahora', '免费试用': 'Prueba gratis', '查看详情': 'Ver más', '立即了解': 'Saber más', '马上开始': 'Empezar ahora' },
  'pt-BR': { '立即下载': 'Baixar agora', '立即体验': 'Experimentar', '免费试用': 'Teste grátis', '查看详情': 'Saiba mais', '立即了解': 'Saiba mais', '马上开始': 'Começar agora' },
  'de-DE': { '立即下载': 'Jetzt herunterladen', '立即体验': 'Jetzt testen', '免费试用': 'Kostenlos testen', '查看详情': 'Mehr erfahren', '立即了解': 'Mehr erfahren', '马上开始': 'Jetzt starten' },
  'fr-FR': { '立即下载': 'Télécharger', '立即体验': 'Essayer', '免费试用': 'Essai gratuit', '查看详情': 'En savoir plus', '立即了解': 'En savoir plus', '马上开始': 'Commencer' },
};

function localizeCopy(copy, locales) {
  const out = {};
  (locales || []).forEach(function (loc) {
    const dict = I18N_CTA[loc] || {};
    out[loc] = {};
    Object.keys(copy || {}).forEach(function (k) {
      const src = String(copy[k] == null ? '' : copy[k]);
      out[loc][k] = dict[src] || src;
    });
  });
  return out;
}

// ── P2-9：合规预审（AI 应用宣传最容易踩的坑）──
function complianceCheck(text) {
  const t = String(text || '').toLowerCase();
  const issues = [];
  for (const group of FORBIDDEN_CLAIMS) {
    for (const w of group) {
      if (t.indexOf(String(w).toLowerCase()) >= 0) {
        issues.push({ level: 'high', rule: '夸大/绝对化用语', hit: w, advice: '改为可证实的描述，或提供佐证' });
        break;
      }
    }
  }
  if (!REQUIRED_DISCLOSURE.some(w => t.indexOf(w) >= 0)) {
    issues.push({ level: 'low', rule: '未标注广告属性', hit: null, advice: '建议出现"广告/推广/赞助"字样，明示广告身份' });
  }
  if (/\d+\s*倍|\d+x|提升\s*\d+%/.test(String(text || ''))) {
    issues.push({ level: 'mid', rule: '效果数字需可证实', hit: null, advice: '数据类宣称需注明来源与测试条件' });
  }
  return { passed: !issues.some(i => i.level === 'high'), issues };
}

// ── P2-8：意图匹配产品化 ──
// 把"用户此刻在解决什么问题"映射到候选（广告/App）。
// 复用已有 intent 基础设施：campaign.intent_tags / intent_profile。
async function intentRecommend(pool, { intent = '', category = '', limit = 10 } = {}) {
  if (!pool || !intent) return [];
  try {
    const kw = String(intent).trim().slice(0, 120);
    // 回退：intent_tags 在很多计划里是空的（本数据集实测全空），
    // 只查它会导致意图搜索永远 0 命中。所以按"意图词 → 品类"也兜一层：
    // 用户输入"写文案"能命中品类含"教育/工具"的计划，而不是什么都返回不了。
    const [rows] = await pool.query(
      `SELECT id, name, advertiser, app_category, goal_type, target_cpm_cny, intent_tags, intent_profile
       FROM adv_campaign
       WHERE review_status='approved' AND status=1
         AND (intent_tags LIKE ? OR intent_profile LIKE ? OR app_category LIKE ? OR name LIKE ?
              OR (? <> '' AND app_category LIKE ?))
       ORDER BY target_cpm_cny DESC LIMIT ?`,
      ['%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%',
        String(category || ''), '%' + String(category || '') + '%', Number(limit) || 10]);
    return rows.map(r => ({
      campaign_id: r.id, name: r.name, advertiser: r.advertiser,
      category: r.app_category || '', goal: r.goal_type || '',
      suggested_bid_cny: Number(r.target_cpm_cny) || 0,
      intent_tags: (() => { try { return JSON.parse(r.intent_tags || '[]'); } catch (e) { return []; } })(),
      // 匹配强度：命中 intent_tags 优于只命中名称
      match: (String(r.intent_tags || '') + String(r.intent_profile || '')).toLowerCase().indexOf(kw.toLowerCase()) >= 0 ? 'strong' : 'weak',
    }));
  } catch (e) { return []; }
}

// ── P3-10：MVP 验证沙箱 ──
// 用真实竞价数据回答"这个 AI 应用想法值不值得做"。
// 前置闸门：App 覆盖度不足时明确 unavailable —— 不拿 18 个 App 编一个市场结论。
async function sandbox(pool, { idea = '', category = '' } = {}) {
  try {
    const mi = require('./market_intel');
    const assets = await mi.assets(pool);
    const gates = assets.gates || [];
    const ready = gates.every(g => g.ok);
    if (!ready) {
      return {
        status: 'unavailable',
        reason: 'App 覆盖度不足，沙箱结论会失真',
        gates: gates.map(g => ({ name: g.name, now: g.now, need: g.need, ok: g.ok })),
        suggestion: '先把「数据资产盘点」的三道闸门做到绿色再启用',
      };
    }
    const rep = await mi.report(pool, { industry: category, country: 'CN' });
    const bids = rep.bid_ranges || [];
    const mid = bids.find(b => b.reliable) || bids[0];
    return {
      status: 'ok',
      idea: String(idea || '').slice(0, 200),
      category,
      market: {
        apps_tracked: rep.apps_total,
        avg_competition: rep.apps.length
          ? +(rep.apps.reduce((s, a) => s + (a.competition || 0), 0) / rep.apps.length).toFixed(2) : 0,
        suggested_entry_bid_cpm_cny: mid ? mid.p50_cpm : null,
        bid_reliable: !!(mid && mid.reliable),
      },
      verdict: (() => {
        if (!mid) return '该品类暂无成交数据，无法给出建议';
        const c = rep.apps.length ? rep.apps.reduce((s, a) => s + (a.competition || 0), 0) / rep.apps.length : 0;
        if (c >= 8) return '竞争激烈：需要差异化或强买量能力';
        if (c >= 4) return '中等竞争：有空间，建议先小范围验证';
        return '竞争较低：可尝试，但需确认需求真实存在';
      })(),
      caveat: '结论基于平台可见的竞价与 App 数据，不等同于市场需求验证。',
    };
  } catch (e) { return { status: 'error', error: e.message }; }
}

module.exports = {
  makeVariants, buildBatchPlan, listVerticals, resolveVertical, localizeCopy,
  complianceCheck, intentRecommend, sandbox,
  VERTICALS, HOOKS, FORBIDDEN_CLAIMS,
};
