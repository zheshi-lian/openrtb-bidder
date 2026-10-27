/* ai_astro_en.js —— 星座英文版提示词 + 英文兜底（2026-10-27）
 *
 * 为什么独立成模块：/en/horoscope/* 用 lang:'en' 调用；英文提示词、英文兜底文案
 * 都在这里维护，routes_ai_tool 只留一行委托，避免再踩 heredoc 转义坑。
 * 口径：psychologically-minded、具体可执行、不制造焦虑、结尾必须带免责一行。
 */
'use strict';

var EN_SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];

var SYS = 'You are a psychologically-minded astrologer. Write in natural, warm, specific English. ' +
  'No vague hedging, no doom, no medical or financial claims. Plain paragraphs only, no markdown. ' +
  'End with exactly one line: "Readings are for reflection and fun - not a substitute for your own judgment."';

function build(b, mode) {
  var signEn = EN_SIGNS.indexOf(b.sign) >= 0 ? b.sign
    : (EN_SIGNS.indexOf(String(b.signEn || '')) >= 0 ? String(b.signEn) : 'Aries');
  var periodEn = ['daily', 'weekly', 'monthly'].indexOf(b.type) >= 0 ? b.type : 'daily';
  var periodLabel = { daily: 'today', weekly: 'this week', monthly: 'this month' }[periodEn];

  if (mode === 'deep') {
    return {
      content: signEn, mode: mode, period: periodEn, lang: 'en',
      system: SYS,
      user: 'Write a complete ' + periodEn + ' deep-dive horoscope for ' + signEn + ' (' + periodLabel + ', 500-700 words).\n' +
        'Structure with bracketed section labels in this exact order: [Energy] [Love & Connections] [Work & Money] [Watch Out] [Do This Today].\n' +
        'Be specific and actionable; tie advice to concrete situations (the commute, the inbox, one conversation). End with the required disclaimer line.'
    };
  }
  return {
    content: signEn, mode: mode, period: periodEn, lang: 'en',
    system: SYS,
    user: 'Write a short ' + periodEn + ' horoscope for ' + signEn + ' (' + periodLabel + ', 110-150 words).\n' +
      'Three compact paragraphs: (1) the dominant energy, (2) one specific opportunity or friction to expect, (3) one concrete thing to do. End with the required disclaimer line.'
  };
}

var EN_ACT = [
  'Write down the one thing you are avoiding, and do its first 10 percent.',
  'Have the conversation you rehearsed in your head - say it out loud once.',
  'Cut one commitment from this week. Protect the space it frees.',
  'Send the message before you overthink it. Short counts.',
  'Take the meeting walk instead of the meeting room.',
  'Finish something small before starting something big.'
];

function fallback(sign, mode) {
  var pick = EN_ACT[Math.abs(String(sign).length * 7 + new Date().getDate()) % EN_ACT.length];
  if (mode === 'deep') {
    return '[Energy]\nYour ruling current favors steady output over sparks this stretch. Slower feedback loops are momentum, not stagnation.\n\n' +
      '[Love & Connections]\nOne relationship needs a plain sentence instead of a hint. Say what you actually want.\n\n' +
      '[Work & Money]\nBatch the boring tasks early; your sharp window comes late in the day. Money moves favor patience over impulse.\n\n' +
      '[Watch Out]\nOvercommitting to look reliable. An honest no protects both of you.\n\n' +
      '[Do This Today]\n' + pick + '\n\n' +
      'Readings are for reflection and fun - not a substitute for your own judgment.';
  }
  return 'The dominant energy favors finishing over starting: close one open loop before you open a new one.\n\n' +
    'Expect a small friction around timing - things arrive later than promised, so build in a buffer and stay gracious about it.\n\n' +
    'One concrete thing to do: ' + pick + '\n\n' +
    'Readings are for reflection and fun - not a substitute for your own judgment.';
}

module.exports = { build: build, fallback: fallback, EN_SIGNS: EN_SIGNS };
