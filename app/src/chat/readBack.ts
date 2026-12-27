// Reading back in the chat beside the movie, a message at a time: where one is, what is new meanwhile, and
// what the mouse wheel means. Without DOM; the rest is in ui/screens/LobbyChat.tsx.

/** Lines the chat has while someone reads back. */
export const BACK_LINES = 5;

export interface Reading {
  /** The newest message in sight. */
  at: string;
  /** The newest there was when it began: what comes after it is new. */
  from: string;
}

interface Message { id: string }

/** One message further up or down. Null: at the newest again. */
export function step(all: readonly Message[], reading: Reading, up: boolean): Reading | null {
  const i = all.findIndex((m) => m.id === reading.at);
  if (i < 0) return null;
  const next = up ? Math.max(0, i - 1) : i + 1;
  return next >= all.length - 1 && !up ? null : { ...reading, at: all[next]!.id };
}

/** What stands there. Null: the message is gone (a deleted history), and with it the place. */
export function view<M extends Message>(all: readonly M[], reading: Reading, isMine: (m: M) => boolean) {
  const i = all.findIndex((m) => m.id === reading.at);
  if (i < 0) return null;
  const seen = Math.max(i, all.findIndex((m) => m.id === reading.from));
  const above = Math.min(BACK_LINES - 1, all.length - 1);
  return {
    shown: all.slice(Math.max(0, i - BACK_LINES + 1), i + 1),
    /** The other's messages that came since, and are not in sight yet. */
    fresh: all.slice(seen + 1).filter((m) => !isMine(m)).length,
    newest: i === all.length - 1,
    /** For the mark at the edge: how much of everything is in sight, and how far down that is (0 to 1). */
    part: Math.min(1, BACK_LINES / all.length),
    down: all.length - 1 > above ? Math.max(0, (i - above) / (all.length - 1 - above)) : 1,
  };
}

/** Pixels of a trackpad to one message. */
const PUSH_PX = 30;
const PAUSE_MS = 250;

/** Turns the wheel into messages: a notch is one, whatever Windows makes of it in pixels, and a trackpad adds up. */
export class WheelSteps {
  private sum = 0;
  private last = -Infinity;

  /** How many messages down, or up if negative. */
  push(e: { deltaY: number; deltaMode: number; timeStamp: number; wheelDeltaY?: number }): number {
    const px = e.deltaMode ? e.deltaY * 40 : e.deltaY;
    if (!px) return 0;
    if (e.timeStamp - this.last > PAUSE_MS || px * this.sum < 0) this.sum = 0;
    this.last = e.timeStamp;
    const notches = e.wheelDeltaY ? Math.abs(e.wheelDeltaY) / 120 : 0;
    if (Number.isInteger(notches) && notches > 0) return Math.sign(px) * notches;
    if (Math.abs(px) >= 90) return Math.sign(px) * Math.round(Math.abs(px) / 100);
    this.sum += px;
    const steps = Math.trunc(this.sum / PUSH_PX) || 0; // no -0
    this.sum -= steps * PUSH_PX;
    return steps;
  }
}
