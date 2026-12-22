// E7 and E8. A modal dialog: the focus stays in it and starts on the safe choice; Esc is that choice.
import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function Confirm({ title, body, keep, ok, onKeep, onOk, children }: {
  title: string;
  body: string;
  keep: string;
  ok: ReactNode;
  onKeep: () => void;
  onOk: () => void;
  /** Fields to fill in first. Enter in one of them is the other choice, not the safe one. */
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  // A layout effect: it closes the dialog while it is still on the page, which is what gives the focus
  // back to the button that opened it.
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    safe.current!.focus();
    return () => d.close();
  }, []);
  return (
    <dialog ref={dialog} className="dialog" role="alertdialog" aria-labelledby="confirm-h" aria-describedby="confirm-b"
      onCancel={(e) => { e.preventDefault(); onKeep(); }}
      // Its keys are its own: Space presses its button, it does not play the movie behind.
      onKeyDown={(e) => e.stopPropagation()}>
      <h2 id="confirm-h" className="dialog__title mq">{title}</h2>
      <p id="confirm-b" className="dialog__body">{body}</p>
      <form className="dialog__form" noValidate onSubmit={(e) => { e.preventDefault(); onOk(); }}>
        {children}
        <div className="dialog__actions">
          <button ref={safe} type="button" className="btn btn--ink-outline" onClick={onKeep}>{keep}</button>
          <button className="btn btn--ink">{ok}</button>
        </div>
      </form>
    </dialog>
  );
}
