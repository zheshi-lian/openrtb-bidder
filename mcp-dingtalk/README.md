# dingtalk-homework MCP Server

家庭作业本的数据入口：把「钉钉班级群 → 结构化作业 → 家庭日历 → 角色任务」暴露成 MCP 工具。

## 工具

| 工具 | 作用 |
|---|---|
| `dingtalk.whoami` | 查看接入状态（是否真实凭据、AgentId、班级群） |
| `dingtalk.group.messages` | 拉取班级群消息文本 |
| `homework.parse` | 群消息 → 结构化作业（date/subject/content/needsParent） |
| `homework.toFamilyCalendar` | 作业 → 家庭日历事件（含家长配合自动拆分） |
| `homework.assign` | 家庭任务 → 按角色拆成子任务 |
| `dingtalk.calendar.upsert` | 家庭日历事件 → 写入钉钉日历 |

## 在客户端里接入（MCP 配置）

```json
{
  "mcpServers": {
    "dingtalk-homework": {
      "command": "node",
      "args": ["d:/训练数据/AI广告/openrtb-bidder/mcp-dingtalk/index.js"]
    }
  }
}
```

## 切真实模式的两个前提

1. **补全 Client Secret**：当前 `.env` 里是掩码值（`I8iX3LAaDV****PxbblSrr27`，中间 4 位缺失）。
   含 `*` 的密钥会被判定无效，服务端自动走演示模式（返回的数据每条都带 `demo:true`，不会冒充真实）。
2. **钉钉开放平台权限**：企业内部应用需开通
   - 群会话消息读取（读班级群消息）
   - 机器人发送消息（把任务推送给家长）
   - 日历读写（把家庭日历写进钉钉日历）
   
   并确认应用已发布、`chatid` 用的是 `openConversationId`（不是群号 UTNR5893 这种短号 —— 短号需要在管理后台查对应的 openConversationId）。

## 隐私边界

- MCP Server 只输出**结构化字段**（日期/科目/内容/是否需要家长），不在工具层保留聊天上下文。
- 传给广告平台的只有数值与枚举特征（如"今天 3 条作业、完成 2 条"），**绝不传**孩子姓名、班级、家长信息、作业原文。
