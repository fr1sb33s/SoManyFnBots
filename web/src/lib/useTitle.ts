import { useEffect } from 'react';

/** Keeps the browser tab title in sync with the current page. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
