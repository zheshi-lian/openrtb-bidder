/**
 * mail_guard.js —— 发信护栏：模拟/测试邮箱绝不走真实 SMTP
 * ---------------------------------------------------------------------------
 * 背景（2026-11-17）：.env 配了真实 SMTP（smtp.163.com），而回归/走查脚本用
 * @demo.dev / @test.com 注册账号 → 验证码邮件发到不存在的域名 → 硬退信回到
 * SMTP_FROM（运营真实邮箱），反复打扰。
 *
 * 纪律：域名不存在的地址发不出也收不到，回显验证码才是诚实的做法。
 *      所有真实发信路径必须先过 canSendRealMail(to)，否则静默跳过。
 */
'use strict';

// 保留的测试/示例域名（RFC 2606 示例域 + 项目内脚本习惯用域）
const MOCK_EMAIL_RE = /(?:@|\.)(?:demo\.dev|test\.com|example\.(?:com|org|net)|invalid|localhost|local|test)$/i;

function isMockEmail(email) {
  return MOCK_EMAIL_RE.test(String(email || '').trim().toLowerCase());
}

function canSendRealMail(email) {
  return !isMockEmail(email) && !!process.env.SMTP_HOST && !!process.env.SMTP_USER;
}

// 模拟邮箱无法收信：验证码回显给调用方（不是真实投递，不谎称 sent）
function shouldEchoCode(email) {
  const { ECHO_VERIFY_CODE } = require('./account_shared');
  return ECHO_VERIFY_CODE || isMockEmail(email);
}

module.exports = { isMockEmail, canSendRealMail, shouldEchoCode, MOCK_EMAIL_RE };
