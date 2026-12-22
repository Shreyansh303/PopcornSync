// What a leaving page tells cleaner.ts: which cache session was its own.
const LEFT = 'popcornsync.left';

export const goodbye = (session: string) => ({ t: LEFT, session });

/** The session in a goodbye, or null for any other message. */
export function sessionOf(data: unknown): string | null {
  const m = data as { t?: unknown; session?: unknown } | null | undefined;
  return m?.t === LEFT && typeof m.session === 'string' && /^[0-9a-f]{16}$/.test(m.session) ? m.session : null;
}
