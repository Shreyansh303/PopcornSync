// Emojis by name in a chat box: ":sob:" becomes 😭 at its second colon, and from ":so" on there is a line of
// them to pick from, just over the box. One line, so that beside a movie it stays in the black bar.
import { useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type RefObject } from 'react';
import { emojify, emojiQuery, suggest } from '../chat/emoji.ts';
import { t } from './strings.ts';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** `field` goes on the input, `line` over it. `keyDown` comes before the box's own keys, and is true for a key it used. */
export function useEmojis(box: RefObject<HTMLInputElement | null>, text: string, write: (text: string) => void) {
  const id = useId();
  const [asked, setAsked] = useState<{ at: number; query: string; chosen: number } | null>(null);
  const query = asked?.query;
  const found = useMemo(() => (query ? suggest(query) : []), [query]);
  /** Where the ":so" begins that Esc has sent the line away for. */
  const dismissed = useRef(-1);
  /** Where the cursor belongs once a changed text is in the box: React leaves it at the end. */
  const caret = useRef<number | null>(null);

  const look = () => {
    const el = box.current;
    const at = el && document.activeElement === el && el.selectionStart === el.selectionEnd ? el.selectionStart : null;
    const q = el && at !== null ? emojiQuery(el.value.slice(0, at)) : null;
    if (q?.at !== dismissed.current) dismissed.current = -1;
    const next = q && dismissed.current < 0 ? q : null;
    setAsked((was) => (was?.at === next?.at && was?.query === next?.query ? was : next && { ...next, chosen: 0 }));
  };
  useLayoutEffect(() => {
    if (caret.current !== null && document.activeElement === box.current) box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
    look();
  }, [text]); // eslint-disable-line -- `look` reads the box, not what was rendered

  const pick = (i: number) => {
    const emoji = found[i]?.emoji;
    if (!asked || !emoji) return;
    const put = `${text.slice(0, asked.at)}${emoji} `;
    caret.current = put.length;
    write(put + text.slice(asked.at + 1 + asked.query.length).trimStart());
  };

  const keyDown = (e: KeyboardEvent): boolean => {
    if (!asked || !found.length || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    const step = STEP[e.key];
    if (step) setAsked({ ...asked, chosen: (asked.chosen + step + found.length) % found.length });
    else if (e.key === 'Tab' || e.key === 'Enter') pick(asked.chosen);
    else if (e.key === 'Escape') {
      dismissed.current = asked.at;
      setAsked(null);
    } else return false;
    e.preventDefault();
    return true;
  };

  const shown = asked !== null && found.length > 0;
  const field = {
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const next = (e.nativeEvent as InputEvent).isComposing ? raw : emojify(raw);
      caret.current = next === raw ? null : emojify(raw.slice(0, e.target.selectionStart ?? raw.length)).length;
      write(next);
    },
    onSelect: look,
    onFocus: look,
    onBlur: () => setAsked(null),
    'aria-autocomplete': 'list' as const,
    'aria-controls': shown ? id : undefined,
    'aria-activedescendant': shown ? `${id}-${asked.chosen}` : undefined,
  };

  const line = shown && (
    // The focus stays in the box.
    <ul id={id} className="emoji-line" role="listbox" aria-label={t('chat.emojis')} onMouseDown={(e) => e.preventDefault()}>
      {found.map((f, i) => (
        // On a move only: in full screen the pointer rests anywhere, and must not choose.
        <li key={f.name} id={`${id}-${i}`} role="option" aria-selected={i === asked.chosen} aria-label={f.name} title={`:${f.name}:`}
          onMouseMove={() => i !== asked.chosen && setAsked({ ...asked, chosen: i })} onClick={() => pick(i)}>
          <span className="emoji-line__emoji">{f.emoji}</span><span className="emoji-line__name">:{f.name}:</span>
        </li>
      ))}
    </ul>
  );
  return { field, line, keyDown };
}
