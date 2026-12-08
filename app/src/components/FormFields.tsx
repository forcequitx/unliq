"use client";

import { useId, useRef } from "react";

/** Optional local date and time field with its hint above the input. */
export function DateTimeField(props: { name: string; label: string; hint: string; defaultValue: string }) {
  const hintId = useId();
  return (
    <label className="field">
      {props.label}
      <span id={hintId} className="hint">
        {props.hint}
      </span>
      <input name={props.name} type="datetime-local" defaultValue={props.defaultValue} aria-describedby={hintId} />
    </label>
  );
}

/** Number field with its hint above the input and an error shown only after interaction (:user-invalid). `maxLabel` adds a button
that fills in `max`; `onValue` hears every change, typed or filled. */
export function AmountField(props: {
  name: string;
  label: string;
  hint: string;
  min?: number;
  max?: number;
  step?: string;
  defaultValue?: string;
  error: string;
  maxLabel?: string;
  onValue?: (value: string) => void;
}) {
  const hintId = useId();
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  /** The error message is announced only while the field is invalid; a hidden message pointed at directly would always be read. */
  const syncInvalid = (input: HTMLInputElement) => {
    const invalid = input.matches(":user-invalid");
    input.setAttribute("aria-invalid", String(invalid));
    input.setAttribute("aria-describedby", invalid ? `${hintId} ${errorId}` : hintId);
  };
  const fillMax = () => {
    const input = field.current;
    if (!input || props.max === undefined) return;
    input.value = String(props.max);
    syncInvalid(input);
    props.onValue?.(input.value);
  };
  const input = (
    <input
      ref={field}
      name={props.name}
      type="number"
      inputMode="decimal"
      min={props.min ?? 0}
      max={props.max}
      step={props.step ?? "0.000001"}
      defaultValue={props.defaultValue}
      required
      aria-invalid="false"
      aria-describedby={hintId}
      onBlur={(event) => syncInvalid(event.currentTarget)}
      onInvalid={(event) => syncInvalid(event.currentTarget)}
      onChange={(event) => {
        if (event.currentTarget.getAttribute("aria-invalid") === "true") syncInvalid(event.currentTarget);
        props.onValue?.(event.currentTarget.value);
      }}
    />
  );
  return (
    <label className="field">
      {props.label}
      <span id={hintId} className="hint">
        {props.hint}
      </span>
      {props.maxLabel !== undefined && props.max !== undefined ? (
        <span className="field-amount">
          {input}
          <button type="button" className="field-max" aria-label={`${props.label}: fill in the most allowed`} onClick={fillMax}>
            {props.maxLabel}
          </button>
        </span>
      ) : (
        input
      )}
      <span id={errorId} className="error-msg">
        {props.error}
      </span>
    </label>
  );
}
