import { useLayoutEffect, useRef } from "react";

/** Ref pointing to the latest value. Used to read the latest state or function without resubscribing to events. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
