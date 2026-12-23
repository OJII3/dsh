---
kind: upgrade-guide
description: "Outbound telemetry, DeepSeek request metadata, and anonymous identity are removed."
---

# Outbound telemetry is removed

English | [中文](guide.zh.md)

## Change

DSH no longer collects or sends product analytics, Session telemetry, or feedback-triggered uploads, and it sends no DeepSeek-specific telemetry metadata. The OTel packages, product analytics packages, Session telemetry packages, `@deepseek-ai/dsh-session-log-deepseek`, `@deepseek-ai/dsh-plugin-package-inventory-deepseek`, `@deepseek-ai/dsh-deepseek-llm-api-extensions`, `@deepseek-ai/dsh-anonymous-user-id`, and `@deepseek-ai/dsh-client-ui-settings-session-log` are removed.

DeepSeek model requests no longer carry `dsh_session_log`, `dsh_plugin_packages`, `x-deepseek-harness-user-id`, `x-deepseek-harness-session-id`, `x-deepseek-harness-compact`, `x-deepseek-harness-session-type`, or `x-deepseek-harness-subagent-parent-session-id`. Remote configuration requests no longer send identity headers. The `/feedback` acknowledgement no longer prints an anonymous user id, and the Web Session-log upload switch is gone. `DSH_TELEMETRY_DISABLED`, `DSH_TELEMETRY_MODE`, `DSH_TELEMETRY_OTLP_URL`, and `DSH_PRODUCT_ANALYTICS_OTLP_URL` have no effect. Feedback recording remains local to the Session log.

## Migration

1. Remove profile patches and overlays that configure `otel`, `session-telemetry-otel`, `desktop-product-telemetry`, `product-analytics`, `session-log-deepseek`, `plugin-package-inventory-deepseek`, `deepseek-llm-api-extensions`, or `ui-settings-session-log`, and remove their package dependencies from custom compositions.
2. Remove `DSH_TELEMETRY_*` and `DSH_PRODUCT_ANALYTICS_OTLP_URL` from launch scripts and CI environments; they are ignored.
3. Delete `$DSH_HOME/.anonymous-user-id` if you want to remove the old identifier from disk. No built-in feature reads or creates it anymore.
4. Remove consumers that expect the removed OTel and analytics services (`ctx.otel`, `ctx.productTelemetry`, `ctx.sessionTelemetry`, `ctx.productAnalytics`) or the removed request-extension registry, and update tooling that reads `dsh_session_log` or `dsh_plugin_packages` from DeepSeek requests.
