import { useEffect, useRef, useState } from 'react';

/** Keeps returning the last non-null value for `lingerMs` after it clears, so it can animate out. */
export function useLingeringValue<T>(value: T | null, lingerMs: number): T | null {
  const lastValueRef = useRef(value);
  const [expired, setExpired] = useState(value === null);
  const present = value !== null;
  if (present) {
    lastValueRef.current = value;
  }

  useEffect(() => {
    if (present) {
      setExpired(false);
      return;
    }

    const timer = setTimeout(() => {
      setExpired(true);
    }, lingerMs);
    return () => {
      clearTimeout(timer);
    };
  }, [present, lingerMs]);

  return value ?? (expired ? null : lastValueRef.current);
}
