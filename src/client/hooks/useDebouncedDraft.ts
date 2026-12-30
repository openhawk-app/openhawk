import { useEffect, useRef, useState } from "react";

const COMMIT_DELAY_MS = 350;

export function useDebouncedDraft<T>(
  applied: T,
  commit: (value: T) => void,
  normalize: (value: T) => T = (value) => value,
) {
  const [draft, setDraft] = useState(applied);
  const appliedKey = JSON.stringify(applied);
  const [syncedKey, setSyncedKey] = useState(appliedKey);
  const [awaitingCommit, setAwaitingCommit] = useState(false);
  const callbacksRef = useRef({ commit, normalize });
  useEffect(() => {
    callbacksRef.current = { commit, normalize };
  });

  if (syncedKey !== appliedKey) {
    setSyncedKey(appliedKey);
    if (awaitingCommit) setAwaitingCommit(false);
    else setDraft(applied);
  }

  useEffect(() => {
    const next = callbacksRef.current.normalize(draft);
    if (JSON.stringify(next) === appliedKey) return;
    const timer = window.setTimeout(() => {
      setAwaitingCommit(true);
      callbacksRef.current.commit(next);
    }, COMMIT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [appliedKey, draft]);

  return [draft, setDraft] as const;
}
