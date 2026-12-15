/**
 * Keep secrets out of logs and error messages.
 * Two layers: exact values we know are secret (tokens, header values, env values),
 * plus patterns that look like secrets (Bearer ..., access_token=..., JWTs).
 */
const known = new Set<string>();

/** Remember a value that must never be printed. Short values are skipped (too many false hits). */
export function addSecret(value: string | undefined): void {
  if (value && value.length >= 8) known.add(value);
}

const PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  [
    /("?\b(?:access_token|refresh_token|id_token|client_secret|code_verifier|password|api[_-]?key)"?\s*[:=]\s*"?)[^"&\s,}]+/gi,
    "$1[redacted]",
  ],
  [/([?&](?:code|token|access_token|refresh_token|key)=)[^&\s"]+/gi, "$1[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[redacted]"],
];

export function redact(text: string): string {
  let out = text;
  for (const secret of known) out = out.split(secret).join("[redacted]");
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** An error's message, with secrets taken out. */
export function safeMessage(err: unknown): string {
  return redact(err instanceof Error ? err.message : String(err));
}
