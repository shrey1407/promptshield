import { useEffect, useState } from 'react';

/**
 * `value`, once it has stopped changing for `delayMs`. Pass a stable value (a primitive or a
 * memoized object): every new identity restarts the timer.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
