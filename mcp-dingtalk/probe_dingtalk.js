/* 探测钉钉群消息接口：哪些能真拉到班级群消息 */
const fs = require('fs');
const path = require('path');
const ENV_FILE = path.join(__dirname, '.env');
const ENV = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith('#')) continue;
  ENV[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const APPKEY = ENV.DINGTALK_APPKEY, APPSECRET = ENV.DINGTALK_APPSECRET;
const GROUPS = (ENV.DINGTALK_GROUPS || '').split(',').map(s => s.trim()).filter(Boolean);
console.log('groups =', GROUPS);

async function token() {
  const r = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: APPKEY, appSecret: APPSECRET }),
  });
  const j = await r.json();
  if (!j.accessToken) throw new Error('token fail: ' + JSON.stringify(j));
  return j.accessToken;
}

async function probe(name, url, opts) {
  try {
    const r = await fetch(url, opts);
    const t = await r.text();
    console.log('\n=== ' + name + ' ===');
    console.log('HTTP ' + r.status + ' :: ' + t.slice(0, 500));
  } catch (e) {
    console.log('\n=== ' + name + ' === ERR: ' + e.message);
  }
}

(async () => {
  const tk = await token();
  console.log('token ok: ' + tk.slice(0, 12) + '…');
  const gid = GROUPS[0];

  // 1) 群信息
  await probe('chat/get ' + gid, 'https://oapi.dingtalk.com/chat/get?access_token=' + encodeURIComponent(tk) + '&chatid=' + encodeURIComponent(gid));

  // 2) 候选：旧版群消息
  await probe('chat/getMessages', 'https://oapi.dingtalk.com/chat/getMessages?access_token=' + encodeURIComponent(tk) + '&chatid=' + encodeURIComponent(gid) + '&maxResults=20');

  // 3) 候选：新版 im 会话消息
  await probe('im conversations messages', 'https://api.dingtalk.com/v1.0/im/conversations/' + encodeURIComponent(gid) + '/messages?maxResults=20', {
    headers: { 'x-acs-dingtalk-access-token': tk },
  });

  // 4) 候选：机器人群消息查询
  await probe('robot groupMessages query', 'https://api.dingtalk.com/v1.0/im/robot/groupMessages/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': tk },
    body: JSON.stringify({ openConversationId: gid, maxResults: 20 }),
  });

  // 5) 候选：chatdata / 会话存档风格
  await probe('chatdata messages', 'https://oapi.dingtalk.com/chatdata/messages?access_token=' + encodeURIComponent(tk) + '&chatid=' + encodeURIComponent(gid));
})().catch(e => console.error('FATAL', e));
