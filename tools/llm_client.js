/**
 * Shared LLM Client for CareerPilot AI
 * Supports Gemini (GEMINI_API_KEY) and OpenAI (OPENAI_API_KEY) with safe JSON parsing and timeouts.
 */

export function getActiveLlmProvider() {
  if ((process.env.GEMINI_API_KEY || '').trim()) return 'gemini';
  if ((process.env.OPENAI_API_KEY || '').trim()) return 'openai';
  return null;
}

export function isLlmConfigured() {
  return getActiveLlmProvider() !== null;
}

/**
 * Call configured LLM provider and return parsed JSON (when expectJson=true) or text.
 * Returns null if no provider is configured or if the upstream request fails.
 */
export async function callLlm({ prompt, systemPrompt = '', expectJson = true, timeoutMs = 12000 }) {
  const provider = getActiveLlmProvider();
  if (!provider || !prompt) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    if (provider === 'gemini') {
      const apiKey = process.env.GEMINI_API_KEY.trim();
      const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
      const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
      const body = {
        contents: [{ parts: [{ text: fullPrompt }] }]
      };
      if (expectJson) {
        body.generationConfig = { responseMimeType: 'application/json' };
      }

      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal
        }
      );
      if (!res.ok) return null;
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) return null;
      return expectJson ? safeParseJson(text) : text.trim();
    }

    if (provider === 'openai') {
      const apiKey = process.env.OPENAI_API_KEY.trim();
      const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
      const messages = [];
      if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
      messages.push({ role: 'user', content: prompt });

      const body = { model, messages };
      if (expectJson) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      if (!res.ok) return null;
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (!text) return null;
      return expectJson ? safeParseJson(text) : text.trim();
    }
  } catch (err) {
    console.warn('[LLM] Request failed, falling back to deterministic engine:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }

  return null;
}

function safeParseJson(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    // Strip markdown code fences if present
    const cleaned = String(rawText)
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}
