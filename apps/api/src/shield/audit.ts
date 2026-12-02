export type SecurityEvent = "origin_denied" | "origin_required" | "bootstrap_disabled" |
 "rate_limited" | "security_counter_unavailable" | "body_too_large" | "forbidden" |
 "invalid_references" | "approval_required" | "ai_capability_denied" | "invalid_ai_output" | "invalid_request_fields" | "invalid_json" | "invalid_json_object" | "invalid_content_type" | "method_denied";
const events = new Set<string>(["origin_denied","origin_required","bootstrap_disabled",
 "rate_limited","security_counter_unavailable","body_too_large","forbidden",
 "invalid_references","approval_required","ai_capability_denied", "invalid_ai_output", "invalid_request_fields", "invalid_json", "invalid_json_object", "invalid_content_type", "method_denied"]);
export function securityRecord(event: SecurityEvent, requestId: string, now = new Date()) {
  if (!events.has(event) || !/^[a-f0-9-]{36}$/i.test(requestId)) throw new Error("invalid_security_event");
  // Explicit allowlist: no headers, passwords, tokens, URLs, prompts, or raw bodies.
  return Object.freeze({kind:"shield.security", version:1, event, requestId, at:now.toISOString()});
}
