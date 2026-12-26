import { useState } from 'react';

/**
 * Pull to refresh. The spinner is for the user's own pull only: shown for every
 * refetch behind the page, it pushed the page down as if it had been pulled.
 */
export function usePull(refetch: () => Promise<unknown>) {
  const [pulling, setPulling] = useState(false);
  const pull = async () => {
    setPulling(true);
    await refetch(); // React Query's refetch resolves on failure too
    setPulling(false);
  };
  return { pulling, pull };
}
