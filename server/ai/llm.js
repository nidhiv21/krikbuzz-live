/**
 * Minimal client for any OpenAI-compatible chat endpoint (Gemini, Groq, OpenRouter...).
 * `json()` resolves to a parsed object, or null for any failure. Callers always have a non-LLM path.
 */
export function createLlm(config, fetchImpl = fetch) {
  if (!config) return { enabled: false, json: async () => null, stats: () => ({ enabled: false }) };
  let failures = 0, openUntil = 0, calls = 0, errors = 0;

  return {
    enabled: true,
    available: () => Date.now() >= openUntil,
    stats: () => ({ enabled: true, model: config.model, calls, errors, paused: Date.now() < openUntil }),
    async json({ system, input, timeoutMs = 6000, maxTokens = 800 }) {
      if (Date.now() < openUntil) return null; // circuit open: do not queue behind a provider that is down
      calls++;
      try {
        const res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model: config.model, temperature: 0.6, max_completion_tokens: maxTokens,
            response_format: { type: 'json_object' },
            ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
            messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }],
          }),
        });
        if (!res.ok) {
          const err = new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
          if (res.status === 429) err.pauseMs = Math.min(600_000, (Number(res.headers.get('retry-after')) || 30) * 1000);
          throw err;
        }
        const content = (await res.json()).choices?.[0]?.message?.content ?? '';
        const parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
        failures = 0;
        return parsed;
      } catch (err) {
        errors++;
        failures++;
        if (err.pauseMs || failures >= 3) openUntil = Date.now() + (err.pauseMs ?? 30_000);
        console.error('[llm]', err.message);
        return null;
      }
    },
  };
}
