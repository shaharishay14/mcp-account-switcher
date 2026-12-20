/** Wrong tries a name gets before it has to wait. */
export const FREE_TRIES = 5;
/** The first wait. Each wrong try after that doubles it, up to MAX_WAIT. */
export const FIRST_WAIT = 60_000;
export const MAX_WAIT = 60 * 60_000;
/** Forget a name this long after its last wrong try. */
const FORGET_AFTER = 24 * 60 * 60_000;
/** Most names remembered at once, so made-up names can't fill memory. */
const MAX_NAMES = 10_000;

interface Tries {
  fails: number;
  /** No more tries until this time (ms). */
  until: number;
  lastFail: number;
}

/**
 * The per-name sign-in limit (M9b). Five wrong tries for one name, then a 1 minute wait that doubles
 * with each further wrong try. It counts names people type, whether or not they exist, so it never
 * tells a guesser which names are real. Works next to the per-address limit on both sign-in forms.
 */
export class NameLimiter {
  private readonly names = new Map<string, Tries>();

  constructor(private readonly now: () => number = Date.now) {}

  /** How long (ms) this name has to wait before its next try. 0 means it may try now. */
  waitFor(name: string): number {
    const tries = this.names.get(name);
    return tries ? Math.max(0, tries.until - this.now()) : 0;
  }

  failed(name: string): void {
    const now = this.now();
    const tries = this.names.get(name) ?? { fails: 0, until: 0, lastFail: now };
    tries.fails += 1;
    tries.lastFail = now;
    if (tries.fails >= FREE_TRIES) tries.until = now + Math.min(MAX_WAIT, FIRST_WAIT * 2 ** (tries.fails - FREE_TRIES));
    this.names.delete(name); // re-insert so the map stays oldest-first
    this.names.set(name, tries);
    if (this.names.size > MAX_NAMES) this.sweep();
  }

  succeeded(name: string): void {
    this.names.delete(name);
  }

  private sweep() {
    const now = this.now();
    for (const [name, tries] of this.names) {
      if (tries.until < now && now - tries.lastFail > FORGET_AFTER) this.names.delete(name);
    }
    while (this.names.size > MAX_NAMES) this.names.delete(this.names.keys().next().value as string);
  }
}
