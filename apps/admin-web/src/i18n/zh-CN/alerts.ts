export const ALERTS_ZH_CN = {
  "alerts.title": "告警升级与通知通道状态",
  "alerts.description": "按区域隔离展示活跃告警、响应服务水平目标（秒）与超时升级链路健康度。",
  "alerts.badge_healthy": "通知通道健康",
  "alerts.search_placeholder": "按告警标题或升级组筛选...",
  "alerts.empty": "当前区域暂无活跃告警。",
  "alerts.col_id": "告警编号",
  "alerts.col_severity": "级别",
  "alerts.col_title": "告警摘要",
  "alerts.col_channel": "通道状态",
  "alerts.col_sla": "响应时限 / 已耗时（秒）",
  "alerts.sla_value": "{已耗时} 秒 / {时限} 秒",
  "alerts.col_target": "升级接收组",
} as const satisfies Record<string, string>;
