"use client";

import { useEffect, useId, useRef, type MouseEvent, type ReactNode } from "react";

import { Icon } from "./Icon";

type Props = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  variant?: "drawer" | "glass";
  /** Extra class for a dialog with its own look, such as a coloured header band. */
  className?: string;
  /** A custom header in place of the plain title; it sits beside the ✕, and `title` then names the dialog for assistive technology. */
  header?: ReactNode;
};

/** Modal native <dialog>: centred, dark "glass", or a drawer on the right. Esc, the ✕ in the top corner and a click pressed and
released on the backdrop close it; focus returns to the opener. */
export function Dialog({ open, title, onClose, children, variant, className, header }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  /** Whether the current press began on the backdrop; a press that began inside the dialog never closes it. */
  const pressedBackdrop = useRef(false);

  /** The dialog element is the target both for its backdrop and for its own padding, so only a point outside its box is the backdrop. */
  const onBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    const dialog = ref.current;
    if (event.target !== dialog || !dialog) return false;
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const close = (
    <button type="button" className="dialog-x" aria-label="Close" onClick={() => ref.current?.close()}>
      <Icon name="close" size={18} />
    </button>
  );

  return (
    <dialog
      ref={ref}
      className={["scroll-area", variant, className].filter(Boolean).join(" ")}
      aria-labelledby={header ? undefined : titleId}
      aria-label={header ? title : undefined}
      data-lenis-prevent
      onClose={onClose}
      onPointerDown={(event) => {
        pressedBackdrop.current = onBackdrop(event);
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && onBackdrop(event)) ref.current?.close();
      }}
    >
      <div className={header ? "dialog-head dialog-head-custom" : "dialog-head"}>
        {header ?? <h2 id={titleId}>{title}</h2>}
        {close}
      </div>
      {children}
    </dialog>
  );
}
