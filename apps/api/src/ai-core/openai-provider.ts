import { CoreError, schema, type Model, type Provider, type Usage } from "./core";

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new CoreError("provider_empty");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) {
        await reader.cancel().catch(() => {});
        throw new CoreError("provider_oversize");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function output(body: Record<string, unknown>): unknown {
  if (body.status !== "completed" || !Array.isArray(body.output)) throw new CoreError("provider_incomplete");
  const texts: string[] = [];
  for (const item of body.output) {
    if (record(item) && item.type === "reasoning") continue;
    if (!record(item) || item.type !== "message" || !Array.isArray(item.content)) throw new CoreError("provider_invalid_output");
    for (const content of item.content) {
      if (record(content) && content.type === "refusal") throw new CoreError("provider_refusal");
      if (!record(content) || content.type !== "output_text" || typeof content.text !== "string") throw new CoreError("provider_invalid_output");
      texts.push(content.text);
    }
  }
  if (texts.length !== 1) throw new CoreError("provider_invalid_output");
  return JSON.parse(texts[0]);
}

export class OpenAIProvider implements Provider {
  constructor(private readonly key: string, private readonly transport: typeof fetch = (input,init) => globalThis.fetch(input,init)) {}

  async generate(model: Model, instructions: string, input: string, requestId: string) {
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), 45_000);
    let body: unknown;
    try {
      const response = await this.transport("https://api.openai.com/v1/responses", {
        method: "POST", redirect: "manual", signal,
        headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", "X-Client-Request-Id": requestId },
        body: JSON.stringify({
          model: model.id, store: false, tools: [], service_tier: "default", max_output_tokens: model.maxOutput,
          reasoning: { effort: "none" }, instructions, input,
          text: { format: { type: "json_schema", name: "observa_analysis_v2", strict: true, schema } },
        }),
      });
      // For a non-success HTTP status, a defensible per-request usage figure is unavailable.
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new CoreError("provider_http_error");
      }
      body = await boundedJson(response);
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw new CoreError(signal.aborted || (error instanceof Error && error.name === "TimeoutError") ? "provider_timeout" :
        error instanceof SyntaxError ? "provider_invalid_json" : "provider_unavailable");
    } finally { clearTimeout(timer); }
    if (!record(body) || !record(body.usage) || typeof body.usage.input_tokens !== "number" || typeof body.usage.output_tokens !== "number") {
      throw new CoreError("provider_usage_missing");
    }
    const usage: Usage = { input: body.usage.input_tokens, output: body.usage.output_tokens };
    const providerId = typeof body.id === "string" && /^resp_[A-Za-z0-9_-]{1,110}$/u.test(body.id) ? body.id : undefined;
    // Unexpected model or service tier can change the price. Preserve the reservation.
    if (body.model !== model.id || body.service_tier !== "default") throw new CoreError("provider_pricing_unknown");
    try { return { value: output(body), usage, providerId }; }
    catch (error) {
      return { value: null, usage, providerId, errorCode: error instanceof CoreError ? error.code : "provider_invalid_output" };
    }
  }
}
