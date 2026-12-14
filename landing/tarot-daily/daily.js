(function () {
  // 今日牌：按日期确定性抽取，同一天所有访客看到同一张（可复核、不随机骗人）
  var DECK = [
    { n: '愚人', s: '🃏', m: '新的开始往往看起来像冒险。今天允许自己什么都不会就出发。', d: '适合：试一件没做过的小事；别急着做长期承诺。' },
    { n: '魔术师', s: '🪄', m: '你手里的资源比你以为的多，缺的只是把它们摆到桌面上。', d: '适合：把想法讲给别人听；别等“准备充分”。' },
    { n: '女祭司', s: '🌙', m: '答案在你心里，只是被噪音盖住了。今天先别问别人。', d: '适合：独处半小时；别在情绪高点回消息。' },
    { n: '皇后', s: '🌷', m: '把精力放回“养”这件事上：人、项目、身体都需要时间。', d: '适合：照顾一件长期的事；别用消耗换进度。' },
    { n: '皇帝', s: '🏛️', m: '模糊的地方需要一条规则来收口。你今天可以定这条规则。', d: '适合：明确边界与负责人；别用强硬掩盖没想清楚。' },
    { n: '恋人', s: '💞', m: '真正的选择不是“都对”，而是你愿意为哪一个承担代价。', d: '适合：做一次取舍；别两头都留着。' },
    { n: '战车', s: '🐎', m: '方向对了，速度才有意义。今天先确认方向，再踩油门。', d: '适合：推进一件拖了很久的事；别用忙碌代替判断。' },
    { n: '力量', s: '🦁', m: '真正的力量是温和而坚定，不是把声音压过别人。', d: '适合：谈一次难谈的话；别硬碰硬。' },
    { n: '隐者', s: '🕯️', m: '向外找答案的时间够多了，今天把灯转向里面。', d: '适合：复盘、写下来；别在人群里做决定。' },
    { n: '命运之轮', s: '🎡', m: '有些变化不由你决定，但你可以决定怎么接。', d: '适合：顺势调整计划；别和周期对抗。' },
    { n: '正义', s: '⚖️', m: '把该算的账算清，心里才会轻。今天适合讲事实，不适合讲情绪。', d: '适合：对齐口径与权益；别含糊过关。' },
    { n: '星星', s: '✨', m: '希望不是盲目乐观，是你愿意再做一次的那点力气。', d: '适合：重启搁置的事；别把期待寄在别人身上。' },
    { n: '月亮', s: '🌘', m: '看不清楚的时候，先别下结论。今天的信息可能有缺口。', d: '适合：多问一句、多核一次；别凭想象补剧情。' },
    { n: '太阳', s: '☀️', m: '今天是表达和被看见的好日子，别把自己藏起来。', d: '适合：公开你的成果；别过度谦虚。' },
    { n: '审判', s: '📯', m: '旧事翻出来不是为了重演，是为了做个了结。', d: '适合：给出结论；别反复回看同一段聊天记录。' }
  ];
  var d = new Date();
  var key = d.getFullYear() * 372 + (d.getMonth() + 1) * 31 + d.getDate();
  var c = DECK[key % DECK.length];
  var dateStr = d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · 星期' + '日一二三四五六'[d.getDay()];
  document.getElementById('today').textContent = dateStr;
  document.getElementById('sigil').textContent = c.s;
  document.getElementById('cardName').textContent = c.n;
  document.getElementById('cardMean').textContent = c.m;
  document.getElementById('cardDo').innerHTML = '<b>' + c.d.split('；')[0].replace('适合：', '今天适合：') + '</b><br>' +
    c.d.split('；').slice(1).join('；').replace('别', '但别');

  // 归因透传：广告点击带来的 imp/cid/pub 原样带进产品页，注册/深度解锁仍能回到计划
  try {
    var q = new URLSearchParams(location.search);
    var keep = ['imp', 'cid', 'pub', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
    var out = [];
    keep.forEach(function (k) { var v = q.get(k); if (v) out.push(k + '=' + encodeURIComponent(v)); });
    if (out.length) document.getElementById('cta').href = '/tool/tarot.html?' + out.join('&');
  } catch (e) {}
})();
