// One place for the Claude model and the request defaults every call shares.
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = "claude-opus-5-5";

export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function claude() {
  return new Anthropic();
}

/**
 * Shared request fields. Effort is set explicitly on every call: it is the only
 * control over how much Opus 5.5 thinks (and so over latency and cost), and the
 * API default moved to "medium" with this model. `max_tokens` has to leave room
 * for that thinking as well as the visible reply.
 *
 * Server-side fallback: if a safety classifier declines a request (rare, but
 * possible), the API retries on Anthropic's recommended fallback model instead
 * of returning an empty response.
 */
export function request(effort, { format, ...rest }) {
  return {
    model: MODEL,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: format ? { effort, format } : { effort },
    ...rest,
  };
}
