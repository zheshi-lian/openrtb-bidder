/* 生成 /guide/tarot/ 塔罗牌义页 ×22（2026-11-28 内容供给引擎 D1-D3，30 天冲刺重启）。
 * 为什么做：11-27 复盘钉死「内容更新 → GPTBot 当日回访」管道是活的（当日抓取实测），
 * 11-15 后来访归零的根因是公开内容停止更新。22 张牌义页 = 结构化可引用内容一次喂 22 个
 * 新 URL——AI 引擎答「XX 牌正位/逆位什么意思」最常引用的页面形态（FAQPage JSON-LD）。
 * 牌义口径：标准韦特塔罗大阿卡纳公共牌义，与 /tool/tarot.html 的 ARCANA 库同名对齐。
 * 运行：node scripts/build_tarot_guides.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
// nav.js 版本串：内容哈希前 10 位（带 ?v= 才命中长缓存，否则每次访问穿隧道校验）
const NAVV = require('crypto').createHash('md5')
  .update(fs.readFileSync(path.join(__dirname, '..', 'public', 'nav.js'))).digest('hex').slice(0, 10);

const OUT = path.join(__dirname, '..', 'public', 'guide', 'tarot');
const SITE = 'https://dellai.xyz';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* 22 张大阿卡纳：韦特标准牌义。up/re = 正逆位短句（与 tarot.html ARCANA 同源对齐）；
 * body = 详解扩写；三场景 = 可摘录的单句结论；advice = 今日可执行建议。 */
const CARDS = [
  { slug: 'yuren', name: '愚人', sym: '🃏', num: 0, up: '新的开始，轻装上路', re: '冲动冒险，先看清脚下',
    upBody: '愚人是大阿卡纳的第一张牌：一个背着行囊的旅人站在悬崖边，仰头看天，迈出下一步。它代表一段旅程的起点——没有包袱、没有预设、对世界保持开放。正位愚人出现时，往往对应一个真正的新开始：新工作、新关系、新习惯，或只是今天决定换一种活法。它的能量是轻的：不是深思熟虑后的出发，而是「相信路会出现在脚下」的天真勇气。',
    reBody: '逆位愚人警告两件事：一是没有看清脚下的冲动——想把事情做成，但准备和风险意识都缺席；二是漫无目的的漂移——很多开始，没有一个走完。逆位不是叫你停下，而是叫你把「跳下去」换成「先看一眼崖有多深」。给冲动加一个最小验证：写下这件事最坏的结局，看自己是否真能接受。',
    career: '正位：适合开启新项目或换赛道，边做边校准。', love: '正位：一段不设防的关系开始，享受当下即可。', wealth: '正位：新的收入尝试可以小额起步。',
    advice: '今天做一件「准备成本为零」的新尝试——它配得上愚人的轻盈。' },
  { slug: 'moshishi', name: '魔术师', sym: '🎩', num: 1, up: '资源齐备，主动创造', re: '才能空转，聚焦一件事',
    upBody: '魔术师站在桌前，一只手指天、一只手指地——他把上天的灵感接到地上变成行动。正位魔术师是「我有全部需要的工具」的牌：技能、信息、人脉、时机都到位了，缺的只是动手。它提醒你：这件事不缺条件，缺的是你的主动宣告——把它说出来、开工、让资源开始流动。',
    reBody: '逆位魔术师的资源还是那些资源，但流动停了：才华在空转、计划停在收藏夹、工具在吃灰。另一种形态是「用错方向」——把说服力用在包装而不是交付上。逆位的解法是减法：从一堆半成品里挑一件，今天把它推进到能给别人看的程度。',
    career: '正位：提案和谈判的好时机，你的表达有说服力。', love: '正位：主动表达心意，关系由你定义。', wealth: '正位：手头的技能可以直接变现。',
    advice: '把一件「想了很久没动手」的事，今天做第一个公开动作。' },
  { slug: 'nvjisi', name: '女祭司', sym: '🌙', num: 2, up: '直觉敏锐，静观其变', re: '忽视内心，被情绪带跑',
    upBody: '女祭司坐在两根柱子之间，帷幕后藏着尚未显形的知识。正位女祭司是「答案已经在里面，只是还没到说的时候」：你的直觉此刻比外部信息更准——那个人没回消息的原因、那个机会背后的东西，你其实已经感觉到了。这张牌允许你按兵不动：先观察，不表态，让信息自己显形。',
    reBody: '逆位女祭司有两种失衡：一是向内封闭——把直觉错当成多疑，把沉默错当成安全；二是向外失守——被表面情绪牵着走，忽略了自己真正知道什么。逆位的功课是「把感觉写下来」：直觉穿过情绪后会留下一条清晰的线索，今天把它记录下来，一周后回看。',
    career: '正位：暂缓表态，你在等信息补全。', love: '正位：对方的真实态度，你的直觉已给出答案。', wealth: '正位：不追不躲，持仓观察。',
    advice: '给直觉三十秒：写下你对某件事的第一感觉，今天只记录，不行动。' },
  { slug: 'huanghou', name: '皇后', sym: '🌷', num: 3, up: '丰饶滋养，善待自己', re: '过度付出，先补自己',
    upBody: '皇后是丰收与滋养的化身：花园、流水、软榻与丰盈的身体。正位皇后出现在「生长」发生的地方——项目在长、关系在深、你在被照顾或有能力照顾别人。它的提醒是：滋养是一种主动行为——给重要的关系浇水、给身体一顿好饭、给创意留一段不赶进度的时间。',
    reBody: '逆位皇后是最常见的「付出失衡」：把自己当成别人的肥料——照顾所有人，唯独忘了自己；或者用物质填塞情绪（买买买、吃吃吃）。逆位皇后的处方很具体：今天做一件只服务自己的事，不产出、不社交、不汇报。空的花盆浇不出花，先补自己的水位。',
    career: '正位：带团队/照顾客户的付出会有回响。', love: '正位：关系进入滋养期，共同经营生活的细节。', wealth: '正位：为长期价值投入（学习/健康/资产）正当时。',
    advice: '今天给自己安排一件「纯滋养」的小事：一顿认真吃的饭、一次不赶路的散步。' },
  { slug: 'huangdi', name: '皇帝', sym: '👑', num: 4, up: '建立秩序，立好边界', re: '控制过紧，学点弹性',
    upBody: '皇帝坐在石座上，手持权杖与宝珠——他是秩序、边界与规则的化身。正位皇帝出现在需要「立规矩」的时刻：项目要定里程碑、关系要划边界、生活要建日程。这张牌的力量不是控制欲，而是「我说到做到」的结构感——你为重要的事建框架，框架替你挡掉消耗。',
    reBody: '逆位皇帝是秩序的两个反面：要么管得太死——用规则代替沟通，把团队/关系管成服从性测试；要么彻底松弛——边界全塌，谁都能来占用你的时间。逆位的解法是「收窄规则」：只保留一条最重要的边界，今天严格执行它，其余的先放。',
    career: '正位：立流程、定里程碑、做减法授权。', love: '正位：认真谈「我们怎么相处」这类边界话题。', wealth: '正位：建预算纪律，纪律就是收益。',
    advice: '今天选一条最重要的边界（时间/精力/金钱），像皇帝一样守住它。' },
  { slug: 'jiaohuang', name: '教皇', sym: '🗝️', num: 5, up: '寻求经验与传统智慧', re: '教条束缚，敢走自己的路',
    upBody: '教皇在两位列信众前，传递经过时间检验的智慧。正位教皇代表「有人已经走过这条路」：导师、前辈、成熟的方法论、行业惯例。这张牌鼓励你先学习再创新——把别人验证过的经验拿来用，不丢人，反而快。它也对应正式的确认：签约、拜师、加入一个成熟体系。',
    reBody: '逆位教皇是「教科书失灵」的时刻：行业惯例不适合你的处境、前辈的经验有隐藏前提、权威的说法你其实并不服。逆位鼓励一次温和的离经叛道：把「大家都这么做」翻译成「他们当时为什么这么做」，再问一句「我的处境还成立吗」——不成立的，改掉。',
    career: '正位：找做过的人问三十分钟，胜过自己摸索三天。', love: '正位：认真考虑见家长/确定关系这类正式确认。', wealth: '正位：跟随成熟的投资框架，别自创。',
    advice: '今天就某个难题，约一位「走过这条路」的人聊十五分钟。' },
  { slug: 'lianren', name: '恋人', sym: '💞', num: 6, up: '重要选择，心之所向', re: '价值观冲突，先对齐再决定',
    upBody: '恋人牌上，亚当与夏娃在天使注视下相遇——这不只是爱情的牌，更是「价值选择」的牌：两条路摆在面前，理智各说各有理，最终拍板的是你的心。正位恋人出现时，那个纠结的选择其实已经有偏向了——这张牌允许你承认它，并为选择负责。它也常对应一段重要关系的深化：从「不错」到「对的人」。',
    reBody: '逆位恋人是「表面合拍、内核错位」：条件都对，价值观对不上；两个人都好，合在一起互相消耗。逆位不急着分开，急着对齐——把各自真正在意的东西摆到桌面上（钱、自由、家庭、成长），看交集还剩多少。对齐之后的选择，才是负责任的选择。',
    career: '正位：两个 offer 之间，选让你心跳的那个。', love: '正位：确认关系或深化承诺的窗口期。', wealth: '正位：把钱花在真正认同的价值上，不跟风。',
    advice: '有一个悬而未决的选择？今天分别写下两条路的「价值观收益」，看心偏向哪边。' },
  { slug: 'zhanche', name: '战车', sym: '🏇', num: 7, up: '势头正好，全力推进', re: '方向漂移，先定目标',
    upBody: '战车的武士立于城前，两匹方向各异的马被他的意志统一。正位战车是纯粹的推进力：目标已定、 momentum 已起、阻力在让路。这张牌说：现在不是怀疑的时候，是踩油门的时候——集中所有资源在这一个方向上，胜利多半属于先冲过线的人。',
    reBody: '逆位战车的马各奔各的：很忙，但方向漂移；很努力，但目标被别人的日程牵着走。逆位的战车要的不是更猛的油门，而是一次停站：重新写下你这周真正的目标（一条，不超过 15 字），再检查今天的忙碌里有多少与它无关。方向对了，力气才不是消耗。',
    career: '正位：冲刺期，集中火力打一个山头。', love: '正位：确定的关系推进（同居/见父母/旅行）。', wealth: '正位：聚焦一个收入主线，砍掉分散的副线。',
    advice: '写下本周唯一目标（15 字内），今天所有动作对齐它，无关的推掉。' },
  { slug: 'liliang', name: '力量', sym: '🦁', num: 8, up: '以柔克刚，耐心驯服', re: '自我怀疑，你比想象中稳',
    upBody: '力量牌上，一位女子温柔地合上一头狮子的口——不是压制，是驯服。正位力量说：真正强的不是硬碰硬，而是持续的温柔施压。面对难缠的人、漫长的事、反复的诱惑，你不需要变狠，需要变稳：每天做一点，不做戏剧化对抗，让时间站在你这边。',
    reBody: '逆位力量是内心的狮子反过头来吓你：自我怀疑（「我可能不行」）、情绪失控后的自责、或者对某个人/事的恐惧被放大。逆位的提醒是事实核查：把「我不行」翻译成「我哪一步还没做」——恐惧通常住在抽象里，落到步骤上就变小了。你的稳定性比你此刻感觉到的强。',
    career: '正位：难谈的沟通用耐心赢，不用情绪赢。', love: '正位：用理解代替争辩，柔软是这段关系的力量。', wealth: '正位：定投式的耐心优于频繁操作。',
    advice: '面对今天最棘手的一件事，用最低的音量、最稳的节奏推进一步。' },
  { slug: 'yinshi', name: '隐士', sym: '🏮', num: 9, up: '独处复盘，答案在静里', re: '过度封闭，找人聊聊',
    upBody: '隐士提着一盏灯站在雪峰上——他离开人群，是为了在安静里看清脚下与来路。正位隐士对应一段必要的独处：复盘、深读、把热闹隔绝在外，听自己真正的判断。这张牌说：现在不是扩张的时候，是回看的时候——你已经积累了足够多的经历，缺的是消化它们的一段安静。',
    reBody: '逆位隐士是「独处」滑向「孤立」：把自己关进回音室，反复咀嚼同一种情绪，拒绝所有外部输入。独处的价值在于复盘后回来，而不是在山洞里住下。逆位的处方是一剂反向操作：今天就一个卡住很久的问题，主动找一个局外人聊十分钟——灯要提在手里照路，不是躲进被子里。',
    career: '正位：深度工作/复盘日，把日程清空半天。', love: '正位：给彼此一点空间，关系反而呼吸。', wealth: '正位：静下来核对自己的资产结构。',
    advice: '今天留一段不插电的独处时间（30 分钟起），复盘一件悬着的事。' },
  { slug: 'mingyunzhilun', name: '命运之轮', sym: '🎡', num: 10, up: '转折点，顺势而为', re: '抗拒变化，松手反而顺',
    upBody: '轮盘转动，命运升起又落下——正位命运之轮宣告：一个周期性的转折正在发生。可能是意外的机会、突然的变化、或「早该来的事终于来了」。这张牌的态度不是控制轮盘，而是识别转动方向：顺势的那部分，加码；逆势的那部分，松手。它提醒你：有些好事不全是努力的结果，是你在对的时机出现在轮边。',
    reBody: '逆位命运之轮的转折没按预期来，或者你正在死抓着轮上正在下沉的那一格不放。逆位的功课是承认周期：项目、关系、行情都有轮转，现在的下坡不等于永久下坡——但死抓着旧周期的尾巴，会让你错过下一轮的上行。问自己一个问题：如果重新开始，我还会选择现在这条路吗？',
    career: '正位：意外机会出现，评估后可以果断接。', love: '正位：关系迎来转机或新阶段。', wealth: '正位：市场周期切换，顺势调整仓位。',
    advice: '识别一件「正在自然发生」的变化，今天做一次顺势的动作而不是对抗。' },
  { slug: 'zhengyi', name: '正义', sym: '⚖️', num: 11, up: '权衡利弊，客观裁决', re: '偏袒失准，把事实摆平',
    upBody: '正义持天平与剑——她量的是事实，不是立场。正位正义出现在需要裁决的时刻：两个方案选哪个、两笔账怎么算、一个争议谁对谁错。这张牌的纪律是：把情绪拿掉，把事实摆上天平——合同要白纸黑字，责任要对等，决策要有据可查。它也对应「因果对账」：之前的选择正在产生对应的结果，无论是哪一种。',
    reBody: '逆位正义是天平被动了手脚：给自己找特殊理由（「这次例外」）、对别人用一套标准对自己用另一套、或者回避一份该面对的账。逆位的解法朴素得近乎无情：把事实写成两列——发生了什么 / 我在其中做了什么，不美化，不甩锅。摆平事实之后，裁决自己会浮现。',
    career: '正位：合同/条款逐条确认，别凭信任裸奔。', love: '正位：公平地谈一次付出与获得的平衡。', wealth: '正位：核对每一笔收支，账目对齐心情也会对齐。',
    advice: '今天做一个「纸面裁决」：把纠结的事写成两列事实，让数字和事实投票。' },
  { slug: 'daodiaoren', name: '倒吊人', sym: '🙃', num: 12, up: '换视角，暂停也是进展', re: '无谓牺牲，及时止损',
    upBody: '倒吊人倒悬在树上，神情平静——他不是被困住，是主动挂上去换一个视角。正位倒吊人说：卡住的时刻，换个角度看，卡住本身就是答案——这个方案走不通，说明它在替你排除；这段等待，让你看清谁在等谁。暂停不是失败，是战略换位。它也对应「为了更大的目标暂时的让渡」：慢一点，值。',
    reBody: '逆位倒吊人是「牺牲上瘾」：明明在无谓消耗，还用「我很拼」「我在忍」给自己颁奖；或者为不值得的事倒挂着不肯下来——因为已经挂了太久，下来就要承认沉没成本。逆位的判据只有一条：这份付出，有人接住吗？没有的话，今天就下来。',
    career: '正位：卡住的方案，换个受众/视角重新讲一遍。', love: '正位：暂时的异地/冷战期，视角换位是解药。', wealth: '正位：观望期不焦虑，等待也是仓位。',
    advice: '挑一件卡住的事，今天用「对方/对手/旁观者」的视角各写三句话。' },
  { slug: 'sishen', name: '死神', sym: '🦋', num: 13, up: '阶段性结束，为新生让路', re: '拖着不放，旧的占着新的位',
    upBody: '死神骑马而过——这是大阿卡纳被误解最深的一张：它极少指物理死亡，几乎总是指「结束」。正位死神宣布：一个阶段确定性地结束了——一段关系、一份工作、一种自我认知。它的仁慈在于「确定」：不再反复拉扯，能量从维持旧结构中解放出来，交给正在萌芽的新周期。',
    reBody: '逆位死神是「该结束的没结束」：早该退出的项目因为面子续着、早该断联的关系因为习惯续着、早已不适用的自我标签因为「我一直是这样的人」续着。逆位死神的提问很锋利：如果今天必须放弃一件东西，你第一个放弃什么？——那个答案，就是已经该结束的。',
    career: '正位：关停一个长期无进展的项目，释放资源。', love: '正位：彻底告别一段关系，为下一段让路。', wealth: '正位：止损离场，落袋为安。',
    advice: '今天正式「结束」一件事：一封告别信、一次归档、一个删除。给它一个仪式。' },
  { slug: 'jiezhi', name: '节制', sym: '🍷', num: 14, up: '调和两端，细水长流', re: '失衡内耗，找回节奏',
    upBody: '节制的天使把水在两只杯之间倒来倒去，一滴不洒——正位节制是「对立的两件事正在被调和」：工作与生活、快与慢、理性与感性。这张牌的方法论是中道：不做极端选择，找第三条路；不一蹴而就，用可持续的节奏。它常出现在「事情正在变顺，但还没到大成」的中段——此刻最忌讳的就是加猛火。',
    reBody: '逆位节制是天平的两端在打架：极端化（全或无）、节奏崩坏（报复性熬夜/报复性消费/三分钟热度）、内在自我打架（一边努力一边否定）。逆位的处方是把「调和」落到身体层面：固定的睡眠、规律的餐食、每天同一时间做同一件小事——节奏回来了，判断力就回来了。',
    career: '正位：跨部门/对立意见的调和，你是那座桥。', love: '正位：性格迥异的两个人找到相处节奏。', wealth: '正位：收支平衡期，维持配置不动。',
    advice: '今天选一件「过了头」的事，主动调低一档；再选一件「不足」的，补一格。' },
  { slug: 'emo', name: '恶魔', sym: '⛓️', num: 15, up: '直面欲望与束缚，看清链条', re: '链条松动，是解开的时机',
    upBody: '恶魔高踞王座，两人被锁在脚下的链上——但链条是松的。正位恶魔是一面诚实的镜子：它让你看清绑住你的东西——一段共生式的依赖、一种戒不掉的消耗、一份「为了钱忍着」的工作——以及背后的真实交易：你用它换什么？看清链条不是堕落，是解开的第〇步。这张牌不允许你再说「我不知道自己为什么停不下来」。',
    reBody: '逆位恶魔是链条松动的时刻：你已经开始觉察（这是巨大的进展）、依赖在减弱、那个「忍不住」的瞬间变少了。逆位的危险不在回弹，而在轻敌——用一次「就这一次」庆祝自由。逆位的动作是加固：把这次松动的触发条件写下来，给下一次诱惑设一个具体的小障碍。',
    career: '正位：看清这份工作真正的交易（钱换了你什么）。', love: '正位：识别关系里的控制与依赖模式。', wealth: '正位：面对一个戒不掉的消费习惯，算它的年成本。',
    advice: '今天诚实地写下一个「绑住你却一直没正视」的东西，只写，不评判。' },
  { slug: 'gao', name: '高塔', sym: '🗼', num: 16, up: '结构崩塌，假象拆除', re: '余震未平，先稳地基',
    upBody: '闪电击中高塔，冠冕坠落，人从高处跌落——正位高塔是突然的崩塌：被拆穿的假象、突然的变化、一夜间失效的旧结构。它的痛在「突然」，它的价值在「真」：塔越高越假，崩塌虽然剧烈，拆掉的从来都是本就不稳的部分。高塔之后的土地是干净的——没有旧墙挡着，你能看见真实的地平线。',
    reBody: '逆位高塔是余震期：崩塌已经发生（或正在缓慢发生），你还站在废墟里确认损失、复盘闪电从哪来。逆位的节奏是先地基后重建：今晚睡好觉、这周吃好饭，比任何「立刻翻盘」的计划都优先。别急着盖新塔——上次塌就是因为地基虚。稳住，再谈新结构。',
    career: '正位：突发变动（裁员/项目砍掉），看到它拆掉了什么假象。', love: '正位：一段关系突然暴露真面目，痛但真。', wealth: '正位：突然的市场波动，检查哪些仓位本来就虚。',
    advice: '如果本周有「塌掉」的事，今天只做一件事：写下它拆掉了哪个假象。' },
  { slug: 'xingxing', name: '星星', sym: '🌟', num: 17, up: '希望重现，静水疗愈', re: '信心波动，先守住微光',
    upBody: '星星下的少女把水倒回池中，头顶一颗大星——这是高塔之后的第一张牌：废墟清理完，天上的星星露出来了。正位星星是安静的希望：不是狂喜，是一种「事情会好起来」的平静确信。它对应疗愈期：创作、学习、修复关系、慢慢恢复元气。星星说要做的事不着急做完——它要的是你重新相信。',
    reBody: '逆位星星是信心的阴天：希望还在，但被怀疑的云盖住了（「做这些有什么用」）；或者你在用忙碌回避真正的失落。逆位的星星不需要你打鸡血，只需要守住微光——把上周让你感觉好一分钟的那件小事再做一次。信心的重建是物理过程：一次一小块。',
    career: '正位：低谷后的恢复期，学新技能/做长期布局。', love: '正位：误会消除后的柔和期，慢慢来。', wealth: '正位：亏损后的修复期，小额试错重建手感。',
    advice: '今天做一件「上周让你感觉好过一分钟」的小事，重复它。' },
  { slug: 'yueliang', name: '月亮', sym: '🌕', num: 18, up: '迷雾弥漫，直觉辨路', re: '雾散出线，恐惧显形',
    upBody: '月亮之下，犬吠、雾起、小径分岔——正位月亮说：此刻的信息是浑浊的。有些事看不清全貌（对方的真话、项目的真实进度、自己的真实动机），而焦虑会把这些浑浊放大成灾难剧本。月亮的导航方式是直觉与谨慎并行：小步走，不签大承诺，记录「我此刻不确定的事」——雾会散，但今晚别赶路。',
    reBody: '逆位月亮是雾开始散：误导你的那件事显形了、你恐惧的大多数没发生、情绪的雾退去后看到了真实的小路。逆位的动作是把「显形的」钉住：把这次看清的东西写下来，它就是你下一次遇到月亮时的解雾公式。恐惧被看见之后，就只是普通的问题清单。',
    career: '正位：信息不全时不做重大承诺，小步验证。', love: '正位：有些感觉说不清，先不定义这段关系。', wealth: '正位：避开看不懂的机会，雾里的高收益是诱饵。',
    advice: '写下此刻最不确定的三件事，各配一个「最小验证动作」，本周只做验证。' },
  { slug: 'taiyang', name: '太阳', sym: '☀️', num: 19, up: '能量充沛，正大光明', re: '光芒受阻，调整节奏',
    upBody: '太阳下的孩童骑着白马，向日葵盛放——正位太阳是大阿卡纳里最明亮的一张：能量、成功、被看见。它对应「事情顺、人也亮」的时段：项目有进展、关系有暖意、身体有劲儿。太阳的成功是透明的成功——不用 tricks，不靠遮掩，把事情摆在阳光下做，反而赢得最快。享受它，也分享它。',
    reBody: '逆位太阳是光芒被挡了一挡：不是天黑，是阴天——积极性被小事磨掉、成果被低估、你在拖一个本该享受的时刻。逆位的太阳要调整的是曝光量：把大事拆小（每个小完成都晒给自己看）、把独乐变分享（好消息说给一个人听）、把过载减下来。阴天里，太阳没有消失，只是需要你调档。',
    career: '正位：成果展示/公开分享的高光期。', love: '正位：关系明朗温暖，一起晒太阳 literal。', wealth: '正位：进账顺畅，慷慨与记录同样重要。',
    advice: '今天把一个好消息告诉一个会为你高兴的人——太阳的能量要流动。' },
  { slug: 'shenpan', name: '审判', sym: '📢', num: 20, up: '复盘清算，响应召唤', re: '逃避自审，二次错过',
    upBody: '天使吹响号角，亡者从棺中起身回应审判——正位审判是「总账时刻」：过去的积累被盘点、旧的选择被重新评估、一个久违的召唤再次响起（那个你搁置已久的机会/联系人/计划）。它对应阶段性的清算与升级：把教训变成系统，把旧账结清，然后带着全部过往响应新阶段。',
    reBody: '逆位审判是「号角响了你没应」：该复盘的不复盘（同样的坑踩第二遍）、该回的联系人不回、该做的决定用「再等等」拖延。逆位审判的代价是「二次错过」——第一次错过是时机，第二次错过是选择。逆位的解法是把逃避具体化：写下你正在拖的那件事，和它拖到今天的真实成本。',
    career: '正位：项目复盘/年度总结，把教训固化成流程。', love: '正位：旧人旧事给二次机会，这次想清楚。', wealth: '正位：年度财务清算，该调的调该关的关。',
    advice: '今天响应一个「久违的召唤」：回那条消息、重启那个计划、约那个人。' },
  { slug: 'shijie', name: '世界', sym: '🌍', num: 21, up: '周期圆满，收获与庆贺', re: '临门欠一脚，补上收尾',
    upBody: '世界的桂冠环绕着翩然起舞的身影——大阿卡纳的最后一张，也是「圆满」的牌：一个周期真正完成了。正位世界对应：项目上线、目标达成、长途走完。它的智慧有两层：一是「收官」本身是技能——把最后 5% 做完、做漂亮、做闭环的人凤毛麟角；二是「庆贺」是必要的仪式——为自己认真庆祝一次，周期才算真正关闭，下一轮才轻装。',
    reBody: '逆位世界是「差一口气」：99% 完成却停在交付前、说好的复盘没做、庆贺被「下一个目标」挤掉。逆位世界的未完成感会悄悄泄漏到下一个周期。解法是把收尾清单化：还差哪三步？今天做一步。以及允许自己庆贺——完成不是理所当然，是你挣来的。',
    career: '正位：项目交付/里程碑达成，做好收尾与庆贺。', love: '正位：关系进入稳定圆满的周期。', wealth: '正位：一轮收益落袋，复盘后开启下一轮。',
    advice: '今天给一个接近完成的事补上最后一脚：交付、归档，或者认真庆祝。' },
];

function faqLd(faqs) {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });
}

function page(c, prev, next) {
  const faqs = [
    { q: `${c.name}正位代表什么？`, a: `${c.name}正位的核心牌义是「${c.up}」。${c.upBody.slice(0, 90)}……` },
    { q: `${c.name}逆位是什么意思？`, a: `${c.name}逆位对应「${c.re}」。${c.reBody.slice(0, 90)}……` },
    { q: `今天抽到${c.name}怎么办？`, a: c.advice },
    { q: `${c.name}在事业 / 感情 / 财富上分别怎么说？`, a: `${c.career} ${c.love} ${c.wealth}` },
  ];
  const faqHtml = faqs.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ');
  const navHtml = [
    prev ? `<a class="pn" href="/guide/tarot/${prev.slug}.html">← ${esc(prev.name)}</a>` : '<span class="pn"></span>',
    `<a class="pn mid" href="/guide/ai-tarot.html">🔮 系列总览</a>`,
    next ? `<a class="pn" href="/guide/tarot/${next.slug}.html">${esc(next.name)} →</a>` : '<span class="pn"></span>',
  ].join('\n  ');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(c.name)}塔罗牌义详解：正位与逆位（含事业感情财富指引）</title>
<meta name="description" content="${esc(c.name)}（${c.sym}，大阿卡纳第 ${c.num} 号）正位牌义「${c.up}」，逆位「${c.re}」。含事业/感情/财富三场景解读、今日建议与常见问题。免费 AI 塔罗可当日实测。">
<link rel="canonical" href="${SITE}/guide/tarot/${c.slug}.html">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(c.name)}塔罗牌义详解：正位与逆位">
<meta property="og:description" content="${esc(c.name)}正位「${c.up}」，逆位「${c.re}」。含三场景解读与今日建议。">
<meta property="og:url" content="${SITE}/guide/tarot/${c.slug}.html">
<style>
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:780px;margin:0 auto;padding:56px 20px 90px}
  h1{font-size:30px;margin:0 0 10px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 26px;font-size:14px}
  h2{font-size:19px;margin:34px 0 12px}
  p{margin:0 0 14px}
  .def{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--acc);border-radius:12px;padding:16px 18px;margin:0 0 8px;color:#d7dbe6}
  .scenes{display:grid;grid-template-columns:1fr;gap:10px;margin-top:6px}
  @media(min-width:620px){.scenes{grid-template-columns:repeat(3,1fr)}}
  .scene{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
  .scene b{display:block;margin-bottom:6px;color:var(--acc)}
  .scene span{font-size:13.5px;color:#c9cede}
  details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  summary{cursor:pointer;font-weight:700;font-size:14.5px}
  details p{color:var(--mut);margin:10px 0 2px;font-size:14px}
  .advice{background:linear-gradient(160deg,rgba(139,92,246,.12),rgba(168,85,247,.06));border:1px solid rgba(139,92,246,.4);border-radius:12px;padding:16px 18px;margin:18px 0}
  .advice b{color:var(--acc)}
  .cta{display:inline-block;margin-top:6px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
  .fine{margin-top:26px;font-size:12.5px;color:var(--mut);border-top:1px solid var(--line);padding-top:14px}
  .crumb{font-size:12px;color:var(--mut);margin-bottom:18px}
  .crumb a{color:var(--mut);text-decoration:none}
  .pnrow{display:flex;justify-content:space-between;gap:10px;margin-top:34px}
  .pn{display:inline-block;padding:10px 14px;border:1px solid var(--line);border-radius:10px;color:var(--fg);text-decoration:none;font-size:13.5px}
  .pn:hover{border-color:var(--acc)}
  .pn.mid{color:var(--acc);border-color:rgba(139,92,246,.4)}
</style>
<script type="application/ld+json">${faqLd(faqs)}</script>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
{"@type":"ListItem","position":1,"name":"免费产品","item":"${SITE}/free-tools.html"},
{"@type":"ListItem","position":2,"name":"AI 塔罗指南","item":"${SITE}/guide/ai-tarot.html"},
{"@type":"ListItem","position":3,"name":"${esc(c.name)}牌义"}]}
</script>
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb"><a href="/free-tools.html">免费产品</a> › <a href="/guide/ai-tarot.html">AI 塔罗指南</a> › ${esc(c.name)}牌义</div>
  <h1>${esc(c.name)}${c.sym}：正位与逆位牌义详解</h1>
  <p class="sub">大阿卡纳第 ${c.num} 号 · 塔罗 22 张系列 · 附事业 / 感情 / 财富指引</p>

  <div class="def"><b>${esc(c.name)}正位：${esc(c.up)}。</b>${esc(c.upBody)}</div>

  <h2>逆位：${esc(c.re)}</h2>
  <p>${esc(c.reBody)}</p>

  <h2>三个场景速读</h2>
  <div class="scenes">
    <div class="scene"><b>事业</b><span>${esc(c.career)}</span></div>
    <div class="scene"><b>感情</b><span>${esc(c.love)}</span></div>
    <div class="scene"><b>财富</b><span>${esc(c.wealth)}</span></div>
  </div>

  <div class="advice"><b>今日建议：</b>${esc(c.advice)}</div>

  <h2>常见问题</h2>
  ${faqHtml}

  <h2>亲手抽一次试试</h2>
  <p>牌义是公共知识，但解读只有结合你的问题才有意思。AppLink 的 AI 塔罗免费免注册：每日一抽当天固定，AI 结合你的问题生成结构化解读。</p>
  <p><a class="cta" href="/tool/tarot.html?utm_source=guide&utm_medium=tarot_${c.slug}&utm_campaign=tarot_series">🔮 抽今日牌（免注册） →</a></p>

  <div class="pnrow">
  ${navHtml}
  </div>

  <p class="fine">牌义口径：标准韦特塔罗大阿卡纳公共牌义体系；页面由 AppLink 塔罗系列生成，与在线工具的 22 张牌库一一对应。塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
</div>
<script defer src="/nav.js?v=${NAVV}"></script>
<script src="/footer.js"></script>
<script src="/track.js" data-app="guide" defer></script>
</body>
</html>`;
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let built = 0;
  CARDS.forEach((c, i) => {
    const prev = CARDS[(i - 1 + CARDS.length) % CARDS.length];
    const next = CARDS[(i + 1) % CARDS.length];
    const html = page(c, prev, next);
    fs.writeFileSync(path.join(OUT, c.slug + '.html'), html);
    built++;
  });
  // 系列索引页：/guide/tarot/index.html（22 张总览 + 各页内链，AI 爬虫的入口枢纽）
  const cells = CARDS.map(c =>
    `<a class="tc" href="/guide/tarot/${c.slug}.html"><span class="s">${c.sym}</span><b>${esc(c.name)}</b><span class="u">${esc(c.up)}</span></a>`).join('\n    ');
  const index = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>塔罗 22 张大牌牌义大全：正位逆位速查（大阿卡纳系列）</title>
<meta name="description" content="22 张大阿卡纳塔罗牌义速查：愚人到世界的正位、逆位核心含义与今日建议，逐张详解页导航。免费 AI 塔罗可当日实测对照。">
<link rel="canonical" href="${SITE}/guide/tarot/index.html">
<style>
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:860px;margin:0 auto;padding:56px 20px 90px}
  h1{font-size:30px;margin:0 0 10px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 26px;font-size:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
  .tc{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;text-decoration:none;color:var(--fg);transition:.15s}
  .tc:hover{border-color:var(--acc);transform:translateY(-2px)}
  .tc .s{font-size:24px}
  .tc b{display:block;margin:6px 0 4px}
  .tc .u{font-size:12px;color:var(--mut)}
  .cta{display:inline-block;margin-top:18px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
</style>
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb" style="font-size:12px;color:var(--mut);margin-bottom:18px"><a style="color:var(--mut);text-decoration:none" href="/free-tools.html">免费产品</a> › <a style="color:var(--mut);text-decoration:none" href="/guide/ai-tarot.html">AI 塔罗指南</a> › 22 张牌义</div>
  <h1>塔罗 22 张大牌牌义大全</h1>
  <p class="sub">大阿卡纳愚人 → 世界 · 每张含正位 / 逆位详解、三场景速读与今日建议 · 点击任意牌进入详解页</p>
  <div class="grid">
    ${cells}
  </div>
  <p><a class="cta" href="/tool/tarot.html?utm_source=guide&utm_medium=tarot_index&utm_campaign=tarot_series">🔮 先抽一张今日牌（免注册） →</a></p>
  <p style="font-size:12.5px;color:var(--mut);margin-top:26px;border-top:1px solid var(--line);padding-top:14px">牌义口径：标准韦特塔罗大阿卡纳公共牌义体系；塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
</div>
<script defer src="/nav.js?v=${NAVV}"></script>
<script src="/footer.js"></script>
<script src="/track.js" data-app="guide" defer></script>
</body>
</html>`;
  fs.writeFileSync(path.join(OUT, 'index.html'), index);
  built++;
  console.log(`built ${built} pages (${CARDS.length} cards + index) -> public/guide/tarot/`);
  console.log('next: ① _bump_versions ② sitemap-guides 增补 22+1 URL ③ IndexNow 提交');
}

main();
