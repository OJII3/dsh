---
kind: upgrade-guide
description: "对外遥测、DeepSeek 请求元数据与匿名身份已移除。"
---

# 对外遥测已移除

[English](guide.md) | 中文

## 变更

DSH 不再收集或发送产品分析、会话遥测或由反馈触发的上传，也不再发送 DeepSeek 专用遥测元数据。OTel 包、产品分析包、会话遥测包、`@deepseek-ai/dsh-session-log-deepseek`、`@deepseek-ai/dsh-plugin-package-inventory-deepseek`、`@deepseek-ai/dsh-deepseek-llm-api-extensions`、`@deepseek-ai/dsh-anonymous-user-id` 与 `@deepseek-ai/dsh-client-ui-settings-session-log` 均已移除。

DeepSeek 模型请求不再携带 `dsh_session_log`、`dsh_plugin_packages`、`x-deepseek-harness-user-id`、`x-deepseek-harness-session-id`、`x-deepseek-harness-compact`、`x-deepseek-harness-session-type` 或 `x-deepseek-harness-subagent-parent-session-id`。远程配置请求不再发送身份标头。`/feedback` 确认文本不再打印匿名用户 id，Web 的会话日志上传开关也已移除。`DSH_TELEMETRY_DISABLED`、`DSH_TELEMETRY_MODE`、`DSH_TELEMETRY_OTLP_URL` 与 `DSH_PRODUCT_ANALYTICS_OTLP_URL` 不再有任何作用。反馈记录仍仅保存在会话日志中。

## 迁移

1. 移除配置了 `otel`、`session-telemetry-otel`、`desktop-product-telemetry`、`product-analytics`、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`deepseek-llm-api-extensions` 或 `ui-settings-session-log` 的 profile patch 与 overlay，并从自定义组合中移除这些包依赖。
2. 从启动脚本和 CI 环境中移除 `DSH_TELEMETRY_*` 与 `DSH_PRODUCT_ANALYTICS_OTLP_URL`；它们会被忽略。
3. 若想从磁盘移除旧标识，请删除 `$DSH_HOME/.anonymous-user-id`。内置功能不再读取或创建它。
4. 移除依赖已移除 OTel 与分析服务（`ctx.otel`、`ctx.productTelemetry`、`ctx.sessionTelemetry`、`ctx.productAnalytics`）或已移除请求扩展注册表的消费方，并更新从 DeepSeek 请求中读取 `dsh_session_log` 或 `dsh_plugin_packages` 的工具。
