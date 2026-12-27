/* fortune_daily.js —— 每日运势确定性引擎 + 完整每日仪式 + 广告位 + 次日回访埋点
 *
 * 设计口径（2026-12-25）：
 *  1. 「今日」感：日期 + 评分 / 幸运色 / 幸运数字 / 吉时 / 宜忌 / 塔罗 / 行动卡全部由
 *     「本地日期 × 星座 × 主题」确定性生成——同一天多次打开一致，跨天必变，给出回访理由。
 *  2. 纯客户端外置脚本：HTML 内联脚本几乎为零，不拖累 routes_seo_check.audit() 的
 *     「正文占比 / 可整段引用」得分（常青 SEO 正文保持不变，180 长尾页仍 100/100）。
 *  3. 广告接入沿用 pub_sdk.js：页面零硬编码单元 ID，boot 按 placement 下发；发奖走同源
 *     中继 /api/astro/reward，浏览器不持密钥；归因域固定注册发布方 dellai.xyz（不可用
 *     location.hostname，否则经站群分流时归因漂移）。
 *  4. 埋点走 track.js 的 window.alTrack：fortune_first_visit / fortune_next_day_return /
 *     fortune_daily_view / tarot_draw / card_flip / actions_done / share_card / share_success /
 *     streak_day / deep_unlock_click / rewarded_granted / ad_fallback。
 */
(function () {
  'use strict';

  var PUB_DOMAIN = 'dellai.xyz';
  var SIGNS = [
    { slug: 'aries', name: '白羊座', glyph: '♈' }, { slug: 'taurus', name: '金牛座', glyph: '♉' },
    { slug: 'gemini', name: '双子座', glyph: '♊' }, { slug: 'cancer', name: '巨蟹座', glyph: '♋' },
    { slug: 'leo', name: '狮子座', glyph: '♌' }, { slug: 'virgo', name: '处女座', glyph: '♍' },
    { slug: 'libra', name: '天秤座', glyph: '♎' }, { slug: 'scorpio', name: '天蝎座', glyph: '♏' },
    { slug: 'sagittarius', name: '射手座', glyph: '♐' }, { slug: 'capricorn', name: '摩羯座', glyph: '♑' },
    { slug: 'aquarius', name: '水瓶座', glyph: '♒' }, { slug: 'pisces', name: '双鱼座', glyph: '♓' }
  ];

  var TOPICS = [
    { slug: 'today', name: '今日运势' }, { slug: 'week', name: '本周运势' },
    { slug: 'month', name: '本月运势' }, { slug: 'career', name: '事业运势' },
    { slug: 'love', name: '感情运势' }, { slug: 'money', name: '财运' },
    { slug: 'study', name: '学业运势' }, { slug: 'health', name: '健康运势' },
    { slug: 'social', name: '人际运势' }, { slug: 'lucky', name: '幸运色与数字' },
    { slug: 'rising', name: '上升星座' }, { slug: 'aspect', name: '星盘相位' },
    { slug: 'compat', name: '配对速配' }, { slug: 'yearly', name: '年度运势' },
    { slug: 'action', name: '宜忌与行动建议' }
  ];

  // 幸运色（名称 + hex）：确定性抽 1 个，分享图与页面卡片共用
  var COLORS = [
    { n: '雾霭蓝', h: '#7dd3fc' }, { n: '琥珀金', h: '#f3d98b' }, { n: '鼠尾草绿', h: '#86efac' },
    { n: '暮光紫', h: '#c4b5fd' }, { n: '珊瑚橘', h: '#fda4af' }, { n: '月白', h: '#e2e8f0' },
    { n: '松石青', h: '#5eead4' }, { n: '赤陶红', h: '#fca5a5' }, { n: '深海蓝', h: '#93c5fd' },
    { n: '丁香粉', h: '#f0abfc' }, { n: '橄榄绿', h: '#bef264' }, { n: '香槟金', h: '#fde68a' }
  ];

  // 78 张全牌库（22 大阿卡纳 + 56 小阿卡纳）：三牌阵（过去 / 现在 / 建议）确定性抽取，含正逆位。
  // 由 scripts/sync_tarot_deck.js 按 scripts/tarot/deck.json 生成，勿手改。
  // page=1 表示这张牌已有牌义页（/guide/tarot/<slug>.html）——只有带它的牌，翻开时才给出「牌义详解」链接。
  // @tarot-deck-begin
  var TAROT = [
    { n: '愚人', up: '轻装启程', rev: '别冲动跳坑', slug: 'yuren', page: 1 },
    { n: '魔术师', up: '资源齐备', rev: '别高估手牌', slug: 'moshishi', page: 1 },
    { n: '女祭司', up: '先听直觉', rev: '别忽略信号', slug: 'nvjisi', page: 1 },
    { n: '皇后', up: '滋养与丰盛', rev: '先照顾自己', slug: 'huanghou', page: 1 },
    { n: '皇帝', up: '立规矩', rev: '别硬扛控制', slug: 'huangdi', page: 1 },
    { n: '教皇', up: '借经验', rev: '可换条路', slug: 'jiaohuang', page: 1 },
    { n: '恋人', up: '真诚选择', rev: '先对齐价值', slug: 'lianren', page: 1 },
    { n: '战车', up: '定向推进', rev: '慢下来校准', slug: 'zhanche', page: 1 },
    { n: '力量', up: '温柔有力', rev: '别耗尽自己', slug: 'liliang', page: 1 },
    { n: '隐士', up: '留白独处', rev: '别把自己关起来', slug: 'yinshi', page: 1 },
    { n: '命运之轮', up: '顺势而为', rev: '抓住可控项', slug: 'mingyunzhilun', page: 1 },
    { n: '正义', up: '公平结算', rev: '别预设结论', slug: 'zhengyi', page: 1 },
    { n: '倒吊人', up: '换个视角', rev: '别白等', slug: 'daodiaoren', page: 1 },
    { n: '死神', up: '果断收尾', rev: '别拖着旧事', slug: 'sishen', page: 1 },
    { n: '节制', up: '调和节奏', rev: '别走极端', slug: 'jiezhi', page: 1 },
    { n: '恶魔', up: '看清执念', rev: '松一松枷锁', slug: 'emo', page: 1 },
    { n: '高塔', up: '破而后立', rev: '提前补漏', slug: 'gao', page: 1 },
    { n: '星星', up: '恢复信心', rev: '别急着否定', slug: 'xingxing', page: 1 },
    { n: '月亮', up: '核实信息', rev: '迷雾会散', slug: 'yueliang', page: 1 },
    { n: '太阳', up: '明朗展开', rev: '别用力过头', slug: 'taiyang', page: 1 },
    { n: '审判', up: '重新评估', rev: '别反复自责', slug: 'shenpan', page: 1 },
    { n: '世界', up: '阶段收口', rev: '差最后一步', slug: 'shijie', page: 1 },
    { n: '权杖一', up: '点火启动', rev: '火苗别熄', slug: 'quanhang-yi' },
    { n: '权杖二', up: '规划再出手', rev: '别只站着想', slug: 'quanhang-er' },
    { n: '权杖三', up: '放眼更远', rev: '别目光短浅', slug: 'quanhang-san' },
    { n: '权杖四', up: '稳住阵脚', rev: '别急着庆祝', slug: 'quanhang-si' },
    { n: '权杖五', up: '良性竞争', rev: '别硬碰硬', slug: 'quanhang-wu' },
    { n: '权杖六', up: '乘胜前进', rev: '别得意太早', slug: 'quanhang-liu' },
    { n: '权杖七', up: '守住立场', rev: '别以一敌十', slug: 'quanhang-qi' },
    { n: '权杖八', up: '快马加鞭', rev: '别同时开太多线', slug: 'quanhang-ba' },
    { n: '权杖九', up: '再撑一下', rev: '别硬扛到崩', slug: 'quanhang-jiu' },
    { n: '权杖十', up: '责任在肩', rev: '学会放下一些', slug: 'quanhang-shi' },
    { n: '权杖侍从', up: '带着好奇出发', rev: '别三分钟热度', slug: 'quanhang-shicong' },
    { n: '权杖骑士', up: '冲劲十足', rev: '有勇也要有谋', slug: 'quanhang-qishi' },
    { n: '权杖王后', up: '自信有光', rev: '别太要强', slug: 'quanhang-wanghou' },
    { n: '权杖国王', up: '有魄力有远见', rev: '别独断', slug: 'quanhang-guowang' },
    { n: '圣杯一', up: '心动与新生', rev: '情感别堵住', slug: 'shengbei-yi' },
    { n: '圣杯二', up: '彼此吸引', rev: '关系失衡了', slug: 'shengbei-er' },
    { n: '圣杯三', up: '朋友相聚', rev: '别热闹过了头', slug: 'shengbei-san' },
    { n: '圣杯四', up: '留意新机会', rev: '别冷落眼前', slug: 'shengbei-si' },
    { n: '圣杯五', up: '失去里仍有留下', rev: '别只盯着失去', slug: 'shengbei-wu' },
    { n: '圣杯六', up: '温暖回忆', rev: '别困在过去', slug: 'shengbei-liu' },
    { n: '圣杯七', up: '选项很多', rev: '先挑一个', slug: 'shengbei-qi' },
    { n: '圣杯八', up: '离开不合适的', rev: '该走却没走', slug: 'shengbei-ba' },
    { n: '圣杯九', up: '心想事成', rev: '别只看表面', slug: 'shengbei-jiu' },
    { n: '圣杯十', up: '阖家圆满', rev: '别把和气当当然', slug: 'shengbei-shi' },
    { n: '圣杯侍从', up: '心意抵达', rev: '别太敏感', slug: 'shengbei-shicong' },
    { n: '圣杯骑士', up: '浪漫邀约', rev: '别只有承诺', slug: 'shengbei-qishi' },
    { n: '圣杯王后', up: '温柔共情', rev: '别让情绪淹没人', slug: 'shengbei-wanghou' },
    { n: '圣杯国王', up: '沉稳包容', rev: '别把情绪憋着', slug: 'shengbei-guowang' },
    { n: '宝剑一', up: '看清真相', rev: '话别说太伤', slug: 'baojian-yi' },
    { n: '宝剑二', up: '做出取舍', rev: '别再回避', slug: 'baojian-er' },
    { n: '宝剑三', up: '允许难过', rev: '别反复揭疤', slug: 'baojian-san' },
    { n: '宝剑四', up: '好好休息', rev: '别躺平太久', slug: 'baojian-si' },
    { n: '宝剑五', up: '赢也要看代价', rev: '别为赢伤人', slug: 'baojian-wu' },
    { n: '宝剑六', up: '渡过去', rev: '行李还没放下', slug: 'baojian-liu' },
    { n: '宝剑七', up: '用点巧劲', rev: '别自作聪明', slug: 'baojian-qi' },
    { n: '宝剑八', up: '束缚是暂时的', rev: '别自己困住自己', slug: 'baojian-ba' },
    { n: '宝剑九', up: '担心多过事实', rev: '别自己吓自己', slug: 'baojian-jiu' },
    { n: '宝剑十', up: '到底就该转身', rev: '别硬撑到底', slug: 'baojian-shi' },
    { n: '宝剑侍从', up: '保持警惕', rev: '别口无遮拦', slug: 'baojian-shicong' },
    { n: '宝剑骑士', up: '直奔目标', rev: '别横冲直撞', slug: 'baojian-qishi' },
    { n: '宝剑王后', up: '清醒看事', rev: '别太尖锐', slug: 'baojian-wanghou' },
    { n: '宝剑国王', up: '理性决断', rev: '别太冷酷', slug: 'baojian-guowang' },
    { n: '星币一', up: '务实的新机会', rev: '别错失眼前', slug: 'xingbi-yi' },
    { n: '星币二', up: '灵活调度', rev: '别什么都想兼顾', slug: 'xingbi-er' },
    { n: '星币三', up: '合作出活', rev: '别单打独斗', slug: 'xingbi-san' },
    { n: '星币四', up: '守住已有', rev: '别抓太紧', slug: 'xingbi-si' },
    { n: '星币五', up: '困难会过去', rev: '别硬撑不求援', slug: 'xingbi-wu' },
    { n: '星币六', up: '给与拿都大方', rev: '别计较着给', slug: 'xingbi-liu' },
    { n: '星币七', up: '耐心等收成', rev: '别半途放弃', slug: 'xingbi-qi' },
    { n: '星币八', up: '一门深入', rev: '别只求快', slug: 'xingbi-ba' },
    { n: '星币九', up: '自给自足', rev: '别只靠物质', slug: 'xingbi-jiu' },
    { n: '星币十', up: '长期稳定', rev: '别只谈钱不谈情', slug: 'xingbi-shi' },
    { n: '星币侍从', up: '好好学门手艺', rev: '别眼高手低', slug: 'xingbi-shicong' },
    { n: '星币骑士', up: '一步一个脚印', rev: '别停着不动', slug: 'xingbi-qishi' },
    { n: '星币王后', up: '把日子过舒坦', rev: '别忽略自己', slug: 'xingbi-wanghou' },
    { n: '星币国王', up: '稳健经营', rev: '别只看账面', slug: 'xingbi-guowang' }
  ];
  // @tarot-deck-end

  var LUCKY_HOURS = ['09:00–11:00', '11:00–13:00', '14:00–16:00', '16:00–18:00', '19:00–21:00', '21:00–23:00'];
  var LUCKY_DIRS = ['东', '南', '西', '北', '东南', '西南', '东北', '西北'];

  // 每个主题 8 条行动 + 4 条宜 + 4 条忌（按「日期×星座×主题」确定性抽 3 / 2 / 2）
  var POOL = {
    today: {
      acts: ['把最拖的一件事先做 10%', '给想感谢的人发条消息', '睡前写三行今天的高光', '散步 20 分钟不想工作', '整理一张桌面或相册', '只喝白开水过完下午', '提前排好明天的第一件事', '关掉一个非必要通知'],
      yi: ['定今日主线', '早一点收尾', '主动沟通'], ji: ['临时加满日程', '反复刷消息', '空腹赶工']
    },
    week: {
      acts: ['给这周定 1 件主线任务', '周中安排一次深度工作', '周五留 30 分钟复盘', '把 2 件可延后的事划掉', '约一个能推动进度的人', '把大目标拆成 3 个里程碑', '固定一个不被打断的时段', '提前备好周一的清单'],
      yi: ['周中做决策', '周末做复盘', '锁定优先级'], ji: ['七天都排满', '临时改主线', '把复盘拖到下周']
    },
    month: {
      acts: ['定本月唯一可交付目标', '拆成 4 周里程碑', '第 1 周只做方向与准备', '月底留半天做总复盘', '删掉一件不产生价值的事', '约一次月度对齐', '记录 3 个本月高光', '给下月留一个钩子'],
      yi: ['月初定目标', '按周推进', '月末收口'], ji: ['同时开三条主线', '月尾才启动', '不做复盘']
    },
    career: {
      acts: ['把结论前置写进汇报', '主动同步一次进度', '为纠结的决策设 48 小时期限', '问一个做成过的人', '先做可逆的那个决定', '整理一份可复用模板', '给协作方一个明确截止时间', '留 20 分钟复盘今天的推进'],
      yi: ['主动同步', '结论前置', '拆小交付'], ji: ['含糊承诺', '闷头硬扛', '临期才说卡点']
    },
    love: {
      acts: ['当面夸一个人而不是发消息', '认真听完一段话不给建议', '把一句感受直接说明白', '给在意的人留一段不被打扰的时间', '约一次很久没见的见面', '把边界温和讲清楚', '少猜一次对方心思', '记下对方今天说的一件小事'],
      yi: ['直接表达', '给空间', '认真听'], ji: ['猜来猜去', '翻旧账', '用测试代替沟通']
    },
    money: {
      acts: ['核对本月固定支出', '给可变消费设一个上限', '大额决策留 24 小时冷静期', '清掉一个不再用的订阅', '记一笔今天的花销', '对比一次同类报价再下单', '给自己设一个攒钱小目标', '把冲动加购移进收藏夹'],
      yi: ['先核固定支出', '比价再下单', '留冷静期'], ji: ['情绪性下单', '跟风加杠杆', '不记账']
    },
    study: {
      acts: ['把大目标拆成 4 轮 25 分钟', '先攻最难的那一段', '做完立刻写一句自测结论', '复习昨天最容易忘的 1 点', '关掉手机完成 1 轮专注', '给知识找一个能用的场景', '用自己的话复述一遍', '结束前列下明天的第一页'],
      yi: ['先做最难', '分段专注', '即学即用'], ji: ['边刷边学', '只收藏不消化', '熬夜赶进度']
    },
    health: {
      acts: ['固定一个睡前放下手机的时间', '起身走动 20 分钟', '久坐每小时站起来 1 次', '今天多喝两杯水', '拉伸 10 分钟', '早睡一次明天再评', '吃一顿不赶时间的饭', '把屏幕亮度调低一点'],
      yi: ['规律作息', '走动放松', '按时吃饭'], ji: ['久坐不动', '睡前刷屏', '空腹赶工']
    },
    social: {
      acts: ['先说结论再给理由', '在群里认真回一条消息', '给家人打个电话', '拒绝一个不想去的局', '当面致谢一个帮过你的人', '把一次误会当面澄清', '少评判多提问一次', '记一个别人的好意'],
      yi: ['先说结论', '把边界讲清', '主动致谢'], ji: ['含糊答应', '背后评价', '抢话打断']
    },
    lucky: {
      acts: ['挑一个幸运色用在今天的小物件上', '记一个顺眼的数字当心理锚点', '往幸运方位走一段路', '在幸运时段做最重要的那件事', '把今天的幸运色写进便签', '穿一件带幸运色的衣服', '给自己一句确定的积极暗示', '把幸运数字设成今天的计时提醒'],
      yi: ['给自己一个锚点', '轻仪式感', '顺势而为'], ji: ['把颜色数字当预测', '迷信替代行动', '反复改主意']
    },
    rising: {
      acts: ['留意今天别人对你的第一印象', '选一套更贴合气质的穿搭', '在陌生场合先说一句自我介绍', '把最想被看见的优势亮出来', '收一收不该扛的场面', '调整一次说话的语速', '记下一条外界反馈', '给气质留一点松弛感'],
      yi: ['呈现真实气质', '先亮优势', '适度留白'], ji: ['用力扮演', '过度防御', '急着证明']
    },
    aspect: {
      acts: ['用「合冲刑拱」复述一次当下关系', '把拉扯的事写成两个选项', '顺流的那件事今天先推', '需要取舍的事设一个截止点', '别在同一天开两场硬碰硬沟通', '给磨合留一句缓冲话', '记录一次相位式的情绪起伏', '先做 120° 顺畅的那一步'],
      yi: ['看懂节奏', '顺势推进', '提前缓冲'], ji: ['硬碰硬', '同天多线开火', '把拉扯当定论']
    },
    compat: {
      acts: ['把「合不合」换成「怎么配合」', '说出一条彼此互补的地方', '为差异多解释一步', '约定一个双方都舒服的沟通方式', '同频的事一起做、互补的事分工', '别用星座给人下结论', '问一次对方最在意的相处细节', '记下今天最顺的一次协作'],
      yi: ['看互补点', '多解释一步', '明确分工'], ji: ['贴标签', '凭星座定生死', '回避差异']
    },
    yearly: {
      acts: ['给今年定 1 个关键词', '标出适合启动的月份', '标出适合收口的月份', '把年度目标拆成 4 个季度', '回顾去年同期最有效的一件事', '删掉一个不再服务于主线的事', '给下半年留一个可交付', '约一次年度复盘'],
      yi: ['定年度关键词', '按季度拆', '留复盘'], ji: ['全年无缝排满', '只定不拆', '年底才回看']
    },
    action: {
      acts: ['把 3 件小事按难度排好序', '先做最容易点亮的一件', '给最拖的一件设 25 分钟', '避开机密的 2 个情绪坑', '做完立刻打勾不反刍', '留 5 分钟记有效/无效', '把明天的第一件事写下来', '今天到此为止不追加'],
      yi: ['先点亮一件', '具体动作', '留复盘'], ji: ['空泛立誓', '临时加码', '熬夜补进度']
    }
  };

  function hashStr(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rng(seed) {
    var h = seed >>> 0;
    return function () {
      h = (Math.imul(h, 1103515245) + 12345) >>> 0;
      return (h >>> 8) / 16777216;
    };
  }
  function pickN(list, n, rand) {
    var copy = list.slice(), out = [];
    while (out.length < n && copy.length) {
      out.push(copy.splice(Math.floor(rand() * copy.length), 1)[0]);
    }
    return out;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function dayKey(offset) {
    var d = new Date(Date.now() + (offset || 0) * 86400000);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function dateLabel(offset) {
    var d = new Date(Date.now() + (offset || 0) * 86400000);
    var wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + wk;
  }
  function signOf(slugOrName) {
    for (var i = 0; i < SIGNS.length; i++) {
      if (SIGNS[i].slug === slugOrName || SIGNS[i].name === slugOrName) return SIGNS[i];
    }
    return SIGNS[6];
  }
  function topicOf(slugOrName) {
    for (var i = 0; i < TOPICS.length; i++) {
      if (TOPICS[i].slug === slugOrName || TOPICS[i].name === slugOrName) return TOPICS[i];
    }
    return TOPICS[0];
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  // 核心：日期 × 星座 × 主题 确定性生成当日全部内容
  function compute(signKey, topicKey, offsetDays) {
    var s = signOf(signKey), t = topicOf(topicKey), day = dayKey(offsetDays);
    var rand = rng(hashStr(day + '|' + s.slug + '|' + t.slug));
    var score = 62 + Math.floor(rand() * 37);            // 62–98
    var dims = {
      energy: clamp(score + Math.floor(rand() * 17) - 8, 40, 99),
      relation: clamp(score + Math.floor(rand() * 17) - 8, 40, 99),
      decision: clamp(score + Math.floor(rand() * 17) - 8, 40, 99)
    };
    var color = COLORS[Math.floor(rand() * COLORS.length)];
    var luckyNumber = 1 + Math.floor(rand() * 9);
    var luckyHour = LUCKY_HOURS[Math.floor(rand() * LUCKY_HOURS.length)];
    var luckyDir = LUCKY_DIRS[Math.floor(rand() * LUCKY_DIRS.length)];
    var pool = POOL[t.slug] || POOL.today;
    var acts = pickN(pool.acts, 3, rand);
    var yi = pickN(pool.yi, 2, rand);
    var ji = pickN(pool.ji, 2, rand);
    var cards = pickN(TAROT, 3, rand).map(function (c, i) {
      var rev = rand() < 0.32;
      // slug / page 随牌带出：翻开后只有「已有牌义页」的牌才给详解链接（page 由 sync_tarot_deck.js 按现有页面标注）
      return { n: c.n, pos: ['过去', '现在', '建议'][i], rev: rev, text: rev ? c.rev : c.up, slug: c.slug, page: c.page ? 1 : 0 };
    });
    var tone = score >= 85 ? '状态在线，适合主动推进主线'
      : score >= 72 ? '节奏平稳，把一件事做扎实就是赢'
        : '能量偏收敛，先收口再启动更稳';
    return {
      day: day, dateLabel: dateLabel(offsetDays), sign: s, topic: t,
      score: score, dims: dims, color: color, luckyNumber: luckyNumber,
      luckyHour: luckyHour, luckyDir: luckyDir, acts: acts, yi: yi, ji: ji,
      tarot: cards, tone: tone
    };
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function track(event, props) {
    try {
      var f = window.alTrack;
      if (typeof f === 'function') f(event, Object.assign({ day: dayKey() }, props || {}));
    } catch (e) { /* 埋点失败不影响主流程 */ }
  }

  // ── 牌义详解链接：只给已生成牌义页的牌（page=1），没有页面的牌不出链接，绝不产生死链 ──
  function cardLink(c, where, index) {
    if (!c || !c.page || !c.slug) return '';
    return '<a class="df-cardlink" data-i="' + index + '" data-card="' + c.slug + '" href="/guide/tarot/' + c.slug +
      '.html?utm_source=daily-fortune&utm_medium=' + where + '&utm_campaign=tarot">「' + c.n + '」牌义详解 →</a>';
  }
  function bindCardLinks(root, info, where) {
    if (!root) return;
    root.querySelectorAll('.df-cardlink').forEach(function (el) {
      el.onclick = function () {
        track('card_guide_click', { sign: info.sign.slug, topic: info.topic.slug, card: el.getAttribute('data-card'),
          index: Number(el.getAttribute('data-i')), where: where });
      };
    });
  }

  // ── 记住星座：合并页按「?sign=（长尾页 / 牌义页带来的延续）> 上次选择 > 页面默认」取星座；长尾页固定用页面自己的星座 ──
  var SIGN_KEY = 'df_sign_v1';
  function knownSign(v) {
    for (var i = 0; i < SIGNS.length; i++) if (SIGNS[i].slug === v || SIGNS[i].name === v) return SIGNS[i].slug;
    return '';
  }
  function urlSign() {
    try { return knownSign(new URLSearchParams(location.search).get('sign')); } catch (e) { return ''; }
  }
  function savedSign() {
    try { return knownSign(localStorage.getItem(SIGN_KEY)); } catch (e) { return ''; }
  }
  function markSign(signKey) {
    var btns = document.querySelectorAll('#df-signs .df-sign');
    for (var i = 0; i < btns.length; i++) {
      btns[i].className = btns[i].getAttribute('data-sign') === signKey ? 'chip df-sign on' : 'chip df-sign';
    }
  }

  // ── 连续打卡（沿用 FortuneApp 的 xp_streak_v1 键，历史打卡不归零）──
  function readStreak() {
    try {
      var s = JSON.parse(localStorage.getItem('xp_streak_v1') || '{}');
      return { last: s.last || '', count: Number(s.count) || 0 };
    } catch (e) { return { last: '', count: 0 }; }
  }
  function bumpStreak() {
    try {
      var today = dayKey(), s = readStreak();
      if (s.last === today) return Math.max(1, s.count);
      var count = s.last === dayKey(-1) ? s.count + 1 : 1;
      localStorage.setItem('xp_streak_v1', JSON.stringify({ last: today, count: count }));
      return count;
    } catch (e) { return 1; }
  }
  // 次日回访埋点：每天每浏览器只报一次，区分首次 / 次日回访 / 当天重复访问
  function visitTrack(signSlug) {
    try {
      var today = dayKey(), v = JSON.parse(localStorage.getItem('fd_visit_v1') || '{}');
      if (v.last === today) { track('fortune_daily_view', { sign: signSlug, revisit: 1 }); return; }
      if (!v.last) track('fortune_first_visit', { sign: signSlug });
      else if (v.last === dayKey(-1)) {
        var streak = bumpStreak();
        track('fortune_next_day_return', { sign: signSlug, streak: streak, gap_days: 1 });
      } else {
        track('fortune_return', { sign: signSlug, gap_days: 2 });
      }
      localStorage.setItem('fd_visit_v1', JSON.stringify({ last: today, count: (v.count || 0) + 1 }));
    } catch (e) { /* ignore */ }
  }

  // ── 广告 boot：归因域固定注册发布方，页面零硬编码单元 ID ──
  var placements = {};
  function bootAds(onReady) {
    var domain = (document.body.getAttribute('data-pub-domain') || PUB_DOMAIN).trim();
    var want = ['astro_deep_unlock', 'ziwei_deep_unlock', 'astro_native', 'tarot_deep_unlock', 'tarot_native'];
    fetch('/api/publisher/boot?domain=' + encodeURIComponent(domain) + '&placements=' + want.join(','))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) return;
        placements = d.placements || {};
        var t = setInterval(function () {
          if (window['平台'] && window['平台'].configure && window['平台'].defineSlot) {
            clearInterval(t);
            try {
              window['平台'].configure({ apiKey: d.publishable_key || '', rewardUrl: '/api/astro/reward', siteDomain: domain });
            } catch (e) {}
            var ids = [];
            document.querySelectorAll('.al-slot[data-placement]').forEach(function (el) {
              var p = placements[el.getAttribute('data-placement')];
              if (!p || !p.ad_unit_id || el.getAttribute('data-defined')) return;
              el.setAttribute('data-defined', '1');
              var spec = {
                format: p.format || 'native', adUnit: p.ad_unit_id,
                cat: el.getAttribute('data-cat') || d.cat || 'astrology',
                geo: el.getAttribute('data-geo') || 'CN', floor: 0,
                placement: el.getAttribute('data-placement') || '', productKey: p.product_key || ''
              };
              try {
                var slot = window['平台'].defineSlot(el, spec);
                if (slot && slot.id) ids.push(slot.id);
              } catch (e) {}
            });
            if (ids.length && window['平台'].refresh) window['平台'].refresh(ids);
            if (typeof onReady === 'function') onReady();
          }
        }, 250);
        setTimeout(function () { clearInterval(t); }, 15000);
      }).catch(function () {});
  }

  // 任务完成深度信号：带 ai_signals 刷新原生位（AppLink 交互特征钩子）
  function boostNative() {
    try {
      var el = document.querySelector('.al-slot[data-placement="astro_native"]');
      var np = placements.astro_native;
      if (!window['平台'] || !el || !np || !np.ad_unit_id) return;
      el.removeAttribute('data-defined');
      window['平台'].defineSlot(el, {
        format: 'native', adUnit: np.ad_unit_id, cat: 'astrology', geo: 'CN', floor: 0,
        placement: 'astro_native', productKey: np.product_key || 'astrology',
        aiSignals: { task_completion_depth: 1, content_generation_engagement: 0.9 }
      });
      if (window['平台'].refresh) window['平台'].refresh();
    } catch (e) {}
  }

  // 激励解锁：granted → 回调；空拍/网络异常 → 免费展开；中途放弃 → 提示
  function unlock(placement, label, onGranted) {
    var unit = (placements[placement] || {}).ad_unit_id;
    track('deep_unlock_click', { placement: placement, sign: (document.body.getAttribute('data-sign') || '') });
    var p = window['平台'];
    if (!p || !p.showRewarded || !unit) {
      track('ad_fallback', { placement: placement, reason: p ? 'placement_missing' : 'sdk_missing' });
      onGranted('fallback');
      return;
    }
    p.showRewarded({ adUnit: unit, placement: placement }).then(function (r) {
      if (r && r.granted) {
        track('rewarded_granted', { placement: placement, impid: r.impid || '' });
        onGranted('rewarded');
        return;
      }
      var why = (r && r.reason) || 'UNKNOWN';
      if (['no_fill', 'NO_FILL', 'network_error', 'REWARD_URL_MISSING'].indexOf(why) >= 0) {
        track('ad_fallback', { placement: placement, reason: why });
        onGranted('fallback');
      } else {
        track('rewarded_denied', { placement: placement, reason: why });
        onGranted('denied:' + why);
      }
    }).catch(function () {
      track('ad_fallback', { placement: placement, reason: 'network_error' });
      onGranted('fallback');
    });
  }

  // ── 水印分享图（canvas 现画现分享，含日期/评分/幸运色/幸运数字/塔罗/行动/连续天数）──
  function nickOf() {
    var el = document.getElementById('df-nick-input');
    return el ? String(el.value || '').trim().slice(0, 12) : '';
  }

  function shareCard(info, nick) {
    track('share_card', { sign: info.sign.slug, topic: info.topic.slug, score: info.score });
    try {
      var S = 2, W = 600, H = 840;
      var c = document.createElement('canvas');
      c.width = W * S; c.height = H * S;
      var x = c.getContext('2d');
      if (!x) return;
      x.scale(S, S);
      var bg = x.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#0f0c29'); bg.addColorStop(0.55, '#1b1740'); bg.addColorStop(1, '#0d1730');
      x.fillStyle = bg; x.fillRect(0, 0, W, H);
      // 确定性星点：同一天同一星座长得一样
      var rand = rng(hashStr(info.day + '|' + info.sign.slug));
      for (var i = 0; i < 46; i++) {
        var r = rand() * 1.6 + 0.4;
        x.globalAlpha = rand() * 0.5 + 0.15;
        x.fillStyle = '#fff';
        x.beginPath(); x.arc(rand() * W, rand() * H, r, 0, Math.PI * 2); x.fill();
      }
      x.globalAlpha = 1;
      x.textAlign = 'center'; x.fillStyle = '#f3d98b';
      x.font = '86px serif'; x.fillText(info.sign.glyph, W / 2, 132);
      x.fillStyle = '#fff'; x.font = 'bold 34px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText(info.sign.name + ' · 今日运势', W / 2, 190);
      x.fillStyle = '#a9a3c9'; x.font = '20px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText(info.dateLabel + ' · ' + info.topic.name + (nick ? ' · ' + nick : ''), W / 2, 226);
      // 评分 + 幸运色 + 幸运数字
      x.fillStyle = '#7dd3fc'; x.font = 'bold 58px sans-serif';
      x.fillText(String(info.score), W / 2, 306);
      x.fillStyle = '#a9a3c9'; x.font = '18px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText('综合评分', W / 2, 334);
      x.fillStyle = info.color.h;
      x.beginPath(); x.arc(W / 2 - 84, 386, 12, 0, Math.PI * 2); x.fill();
      x.fillStyle = '#e8eefc'; x.font = '20px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText('幸运色 ' + info.color.n + '　·　幸运数字 ' + info.luckyNumber, W / 2 + 20, 392);
      // 今日塔罗
      var lead = info.tarot[1] || info.tarot[0];
      x.fillStyle = '#c4b5fd'; x.font = '20px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText('今日塔罗 · ' + lead.n + (lead.rev ? '（逆）' : '（正）') + '「' + lead.text + '」', W / 2, 444);
      // 三件行动
      x.textAlign = 'left';
      var y = 516;
      info.acts.forEach(function (t, j) {
        x.strokeStyle = '#3b5a8f'; x.lineWidth = 2;
        x.beginPath(); x.roundRect(70, y - 26, 28, 28, 7); x.stroke();
        x.fillStyle = '#e8eefc'; x.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
        x.fillText((j + 1) + '. ' + t, 114, y - 3);
        y += 64;
      });
      // 水印 + 连续天数
      var streak = readStreak().count;
      x.textAlign = 'center'; x.fillStyle = '#7dd3fc'; x.font = '20px "PingFang SC","Microsoft YaHei",sans-serif';
      x.fillText('dellai.xyz · 每日运势' + (streak >= 2 ? ' · 🔥 连续 ' + streak + ' 天' : ''), W / 2, H - 54);
      var finish = function (blob) {
        var file = blob ? new File([blob], 'fortune-card.png', { type: 'image/png' }) : null;
        var nav = navigator;
        if (file && nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
          nav.share({ files: [file], title: info.sign.name + ' · 今日运势' })
            .then(function () { track('share_success', { sign: info.sign.slug, topic: info.topic.slug, via: 'webshare' }); })
            .catch(function () {});
        } else {
          var a = document.createElement('a');
          a.href = blob ? URL.createObjectURL(blob) : c.toDataURL('image/png');
          a.download = '每日运势-' + info.day + '.png';
          a.click();
          track('share_success', { sign: info.sign.slug, topic: info.topic.slug, via: 'download' });
        }
      };
      if (c.toBlob) c.toBlob(finish, 'image/png'); else finish(null);
    } catch (e) { /* 分享失败不影响主流程 */ }
  }

  // ── 当日 AI 相位简报（仅合并页；异步流式 + 同日同星座缓存 + 失败回落确定性文案）──
  function localReading(info) {
    return '【能量状态】' + info.score + ' 分，' + info.tone + '。\n' +
      '【幸运锚点】' + info.color.n + '（' + info.color.h + '）与数字 ' + info.luckyNumber +
      '；' + info.luckyHour + ' 适合推进主线，方位偏' + info.luckyDir + '。\n' +
      '【今日一牌】' + info.tarot[1].n + '（' + (info.tarot[1].rev ? '逆位' : '正位') +
      '）提示「' + info.tarot[1].text + '」。\n' +
      '【行动建议】先做「' + info.acts[0] + '」，再依次翻开下面三张行动卡。';
  }
  function loadAiReading(info) {
    var box = document.getElementById('df-ai');
    if (!box) return;
    var key = 'fd_ai_v1_' + info.sign.slug + '_' + info.day;
    var render = function (text, tag) {
      box.innerHTML = '<b>✦ ' + info.sign.name + ' · 今日 AI 相位简报</b><span>' +
        esc(text) + '</span><small style="display:block;margin-top:6px;color:#7c8aa5;font-size:11.5px">' +
        (tag || 'AI 生成') + ' · 仅供娱乐与自我觉察，不构成任何决策建议</small>';
    };
    try {
      var cached = localStorage.getItem(key);
      if (cached) { render(cached, '今日已生成 · 缓存'); return; }
    } catch (e) {}
    box.innerHTML = '<b>✦ ' + info.sign.name + ' · 今日 AI 相位简报</b>' +
      '<span class="df-ai-load">正在对齐今天的相位…</span>';
    track('ai_reading_start', { sign: info.sign.slug, day: info.day });
    if (!window.aiToolStream) { render(localReading(info), '本地即时解读'); track('ai_reading_fallback', { sign: info.sign.slug, reason: 'no_stream' }); return; }
    var started = false;
    window.aiToolStream({
      tool: 'astrology', mode: 'overview', sign: info.sign.name, type: 'daily', style: 'psych', focus: ''
    }, {
      onDelta: function (t) {
        if (!t) return;
        if (!started) { started = true; box.innerHTML = '<b>✦ ' + info.sign.name + ' · 今日 AI 相位简报</b><span></span>'; }
        var sp = box.querySelector('span');
        if (sp) sp.textContent += t;
      },
      onDone: function (payload) {
        var text = started ? (box.querySelector('span') ? box.querySelector('span').textContent : '') : (payload && payload.result) || '';
        if (!text) { render(localReading(info), '本地即时解读'); track('ai_reading_fallback', { sign: info.sign.slug, reason: 'empty' }); return; }
        render(text, 'AI 生成');
        try { localStorage.setItem(key, text); } catch (e) {}
        track('ai_reading_success', { sign: info.sign.slug, day: info.day, source: (payload && payload.source) || 'llm' });
      },
      onError: function (e) {
        render(localReading(info), '本地即时解读');
        track('ai_reading_fallback', { sign: info.sign.slug, reason: (e && e.message || 'error').slice(0, 60) });
      }
    }).catch(function () {
      if (!started) { render(localReading(info), '本地即时解读'); track('ai_reading_fallback', { sign: info.sign.slug, reason: 'network' }); }
    });
  }

  // ── 紧凑模式（180 长尾页）：在 #df-today 渲染当日卡 + 互动钩子 ──
  function mountCompact(info) {
    var host = document.getElementById('df-today');
    if (!host) return;
    var streak = readStreak().count;
    host.innerHTML =
      '<div class="df-head"><b>' + info.sign.glyph + ' ' + info.sign.name + ' · 今日运势</b>' +
      '<span>' + info.dateLabel + (streak >= 2 ? ' · 🔥 连续 ' + streak + ' 天' : '') + '</span></div>' +
      '<div class="df-grid">' +
        '<div class="df-score"><b>' + info.score + '</b><span>综合评分</span></div>' +
        '<div class="df-lucky"><i style="background:' + info.color.h + '"></i><b>' + info.color.n + '</b><span>幸运色</span></div>' +
        '<div class="df-lucky"><b>' + info.luckyNumber + '</b><span>幸运数字</span></div>' +
        '<div class="df-lucky"><b>' + info.luckyHour + '</b><span>幸运时段 · ' + info.luckyDir + '方</span></div>' +
      '</div>' +
      '<p class="df-tone">' + info.tone + '。</p>' +
      '<p class="df-yiji"><span>宜 ' + info.yi.join(' · ') + '</span><span>忌 ' + info.ji.join(' · ') + '</span></p>' +
      '<div class="df-tarot"><b>🃏 今日一牌 · ' + info.tarot[1].n + (info.tarot[1].rev ? '（逆）' : '（正）') + '</b><span>' + info.tarot[1].text + '</span>' +
        cardLink(info.tarot[1], 'today_card', 1) + '</div>' +
      '<div class="df-acts"><b>今日 3 件可做的小事</b><ol>' + info.acts.map(function (a) { return '<li>' + a + '</li>'; }).join('') + '</ol></div>' +
      '<div class="df-btns"><button type="button" id="df-share">🖼 生成水印分享图</button>' +
      '<button type="button" id="df-deep">▶ 看段视频，抽完整三牌阵</button></div>' +
      '<p class="df-msg" id="df-msg"></p>';
    bindCardLinks(host, info, 'today_card');
    var sBtn = document.getElementById('df-share');
    var dBtn = document.getElementById('df-deep');
    var msg = document.getElementById('df-msg');
    if (sBtn) sBtn.onclick = function () { bumpStreak(); shareCard(info, nickOf()); };
    if (dBtn) dBtn.onclick = function () {
      dBtn.disabled = true; msg.textContent = '正在加载广告…';
      unlock('tarot_deep_unlock', '深度解析', function (via) {
        dBtn.disabled = false;
        if (via === 'rewarded' || via === 'fallback') {
          boostNative();
          msg.textContent = '已解锁，正在打开今日三牌阵…';
          // 落到合并页的完整三牌阵，带上本页星座：从「天蝎座事业运势」点进来看到的仍是天蝎座
          setTimeout(function () {
            location.href = '/daily-fortune.html?sign=' + info.sign.slug + '&utm_source=fortune&utm_medium=longtail_unlock&utm_campaign=tarot';
          }, 400);
        } else {
          msg.textContent = '要看完整个视频才能解锁哦（' + String(via).replace('denied:', '') + '）。';
        }
      });
    };
  }

  // ── 完整仪式模式（/daily-fortune.html）──
  function mountFull(info) {
    var host = document.getElementById('df-ritual');
    if (!host) return;
    var streak = readStreak().count;
    host.innerHTML =
      '<div class="df-head"><b>' + info.sign.glyph + ' ' + info.sign.name + ' · ' + info.topic.name + '</b>' +
      '<span>' + info.dateLabel + (streak >= 2 ? ' · 🔥 连续 ' + streak + ' 天' : '') + '</span></div>' +
      '<div class="df-grid">' +
        '<div class="df-score"><b>' + info.score + '</b><span>综合评分</span></div>' +
        '<div class="df-lucky"><i style="background:' + info.color.h + '"></i><b>' + info.color.n + '</b><span>幸运色</span></div>' +
        '<div class="df-lucky"><b>' + info.luckyNumber + '</b><span>幸运数字</span></div>' +
        '<div class="df-lucky"><b>' + info.luckyHour + '</b><span>幸运时段 · ' + info.luckyDir + '方</span></div>' +
      '</div>' +
      '<p class="df-tone">' + info.tone + '。</p>' +
      '<p class="df-yiji"><span>宜 ' + info.yi.join(' · ') + '</span><span>忌 ' + info.ji.join(' · ') + '</span></p>' +
      '<div class="df-ai" id="df-ai"></div>' +
      '<h3 class="df-sub">🃏 抽今日塔罗 · 三牌阵（过去 / 现在 / 建议）</h3>' +
      '<div class="df-tarot3" id="df-tarot3">' + info.tarot.map(function (c, i) {
        return '<div class="df-card" data-i="' + i + '"><div class="df-cardin">' +
          '<div class="df-back">✦ ' + c.pos + ' · 点击翻牌</div>' +
          '<div class="df-front"><b>' + c.n + (c.rev ? ' · 逆' : ' · 正') + '</b><span>' + c.text + '</span>' + cardLink(c, 'ritual', i) + '</div>' +
          '</div></div>';
      }).join('') + '</div>' +
      '<h3 class="df-sub">🧩 破局行动卡 · 翻开今天的三件事</h3>' +
      '<div class="df-acts3" id="df-acts3">' + info.acts.map(function (a, i) {
        return '<div class="df-act" data-i="' + i + '"><span class="df-box"></span><span>' + a + '</span></div>';
      }).join('') + '</div>' +
      '<div class="df-btns"><button type="button" id="df-share">🖼 生成今日星签 · 水印分享图</button>' +
      '<button type="button" id="df-checkin">✓ 今日打卡 · 连续天数</button></div>' +
      '<p class="df-msg" id="df-msg"></p>';
    bindCardLinks(document.getElementById('df-tarot3'), info, 'ritual');

    var tarotDone = 0, actsDone = 0;
    document.querySelectorAll('#df-tarot3 .df-card').forEach(function (el) {
      el.onclick = function () {
        if (el.className.indexOf('flipped') >= 0) return;
        el.className += ' flipped';
        tarotDone++;
        track('tarot_draw', { sign: info.sign.slug, index: Number(el.getAttribute('data-i')), count: tarotDone });
        if (tarotDone === 3) boostNative();
      };
    });
    document.querySelectorAll('#df-acts3 .df-act').forEach(function (el) {
      el.onclick = function () {
        var on = el.className.indexOf('done') >= 0;
        el.className = on ? 'df-act' : 'df-act done';
        actsDone += on ? -1 : 1;
        track('card_flip', { sign: info.sign.slug, topic: info.topic.slug, done: !on, count: actsDone });
        if (actsDone === 3) {
          track('actions_done', { sign: info.sign.slug, topic: info.topic.slug, count: 3 });
          boostNative();
          document.getElementById('df-msg').textContent = '🎉 三件全做完——明天来抽新的行动卡，连续天数会继续累计。';
        }
      };
    });
    var shareBtn = document.getElementById('df-share');
    var checkBtn = document.getElementById('df-checkin');
    var msg = document.getElementById('df-msg');
    if (shareBtn) shareBtn.onclick = function () { bumpStreak(); shareCard(info, nickOf()); };
    if (checkBtn) checkBtn.onclick = function () {
      var n = bumpStreak();
      track('streak_day', { sign: info.sign.slug, count: n });
      msg.textContent = n >= 2 ? '🔥 已连续打卡 ' + n + ' 天，明天同一时间来领新星签。' : '✓ 今日已打卡，明天来领新星签。';
    };
    loadAiReading(info);
  }

  // 15 个主题锚点的「今日」实时内容：解决 index.html → /daily-fortune.html#<topic> 死锚点
  function renderTopics(signKey) {
    var s = signOf(signKey);
    TOPICS.forEach(function (t) {
      var live = document.getElementById('df-live-' + t.slug);
      if (!live) return;
      var d = compute(s.slug, t.slug, 0);
      live.innerHTML =
        '<div class="df-topic-day"><b>' + d.score + ' 分</b> · ' + d.tone +
        ' · 宜 ' + d.yi.join(' / ') + '，忌 ' + d.ji.join(' / ') +
        ' · 今日塔罗「' + d.tarot[1].n + '」：' + d.tarot[1].text + '</div>' +
        '<a class="df-topic-go" href="/fortune/' + s.slug + '/' + t.slug + '.html">' +
        s.glyph + ' ' + s.name + t.name + ' 完整解读 →</a>';
    });
  }

  function mount() {
    var body = document.body;
    var signKey = body.getAttribute('data-sign') || 'libra';
    var topicKey = body.getAttribute('data-topic') || 'today';
    var mode = body.getAttribute('data-fortune-mode') || (document.getElementById('df-ritual') ? 'full' : 'compact');
    var signSource = 'page';
    if (mode === 'full') {
      // 合并页的 data-sign 只是静态默认值：先看链接带来的 ?sign=，再看上次选过的星座（长尾页固定用页面自己的星座）
      var fromUrl = urlSign(), remembered = savedSign();
      if (fromUrl) { signKey = fromUrl; signSource = 'url'; }
      else if (remembered) { signKey = remembered; signSource = 'saved'; }
      else signSource = 'default';
      body.setAttribute('data-sign', signKey);
      markSign(signKey);
    }
    var info = compute(signKey, topicKey, 0);
    visitTrack(info.sign.slug);
    track('fortune_compute', { sign: info.sign.slug, topic: info.topic.slug, score: info.score, sign_source: signSource });
    if (mode === 'full') { mountFull(info); renderTopics(signKey); } else mountCompact(info);
    bootAds();
    return info;
  }

  // 切换星座后重渲染当日仪式与 15 主题锚点，不重载页面；选择会被记住，下次打开直接是自己的星座
  function selectSign(signKey) {
    var slug = signOf(signKey).slug;
    document.body.setAttribute('data-sign', slug);
    try { localStorage.setItem(SIGN_KEY, slug); } catch (e) { /* 存不住（隐私模式等）不影响本次使用 */ }
    markSign(slug);
    var isFull = !!document.getElementById('df-ritual');
    var info = compute(signKey, document.body.getAttribute('data-topic') || 'today', 0);
    track('sign_select', { sign: info.sign.slug });
    if (isFull) { mountFull(info); renderTopics(info.sign.slug); } else mountCompact(info);
    boostNative();
    return info;
  }

  window.FortuneDaily = {
    SIGNS: SIGNS, TOPICS: TOPICS, TAROT: TAROT, compute: compute, mount: mount, selectSign: selectSign,
    renderFull: mountFull, renderCompact: mountCompact, renderTopics: renderTopics,
    dayKey: dayKey, dateLabel: dateLabel, bumpStreak: bumpStreak,
    shareCard: shareCard, unlock: unlock, bootAds: bootAds, track: track
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
