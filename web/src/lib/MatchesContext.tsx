import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MatchSummary } from '../types';
import { api, friendlyError } from './api';
import { formatCount } from './format';

export type ImportStatus = 'queued' | 'uploading' | 'done' | 'duplicate' | 'error';

export interface ImportItem {
  id: string;
  fileName: string;
  status: ImportStatus;
  message: string;
}

interface MatchesContextValue {
  /** null while loading for the first time. */
  matches: MatchSummary[] | null;
  loadError: string | null;
  imports: ImportItem[];
  pickFiles: () => void;
  importFiles: (files: File[]) => void;
  dismissImport: (id: string) => void;
  removeMatch: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** True when the one-minute auto-refresh timer is enabled. */
  autoRefresh: boolean;
  /** Whole seconds until the next auto-refresh (0 when disabled). */
  autoRefreshRemaining: number;
  toggleAutoRefresh: () => void;
  /** Increments after every successful refresh, so pages can reload live data. */
  dataVersion: number;
}

const MatchesContext = createContext<MatchesContextValue | null>(null);

export function useMatches(): MatchesContextValue {
  const value = useContext(MatchesContext);
  if (!value) throw new Error('useMatches must be used inside <MatchesProvider>');
  return value;
}

const AUTO_REFRESH_INTERVAL_MS = 60_000;
const AUTO_REFRESH_STORAGE_KEY = 'smfb:auto-refresh';

let importCounter = 0;
function nextImportId(): string {
  importCounter += 1;
  return `import-${Date.now()}-${importCounter}`;
}

/** Mirrors the server's ordering: newest played match first, then import time. */
function sortByNewest(matches: MatchSummary[]): MatchSummary[] {
  const time = (match: MatchSummary) => {
    const played = match.playedAt ? Date.parse(match.playedAt) : Number.NaN;
    if (Number.isFinite(played)) return played;
    const imported = Date.parse(match.importedAt);
    return Number.isFinite(imported) ? imported : 0;
  };
  return [...matches].sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id));
}

function lobbySummary(match: MatchSummary): string {
  const { bots, realPlayers } = match.lobby;
  return `${formatCount(bots)} ${bots === 1 ? 'bot' : 'bots'} · ${formatCount(realPlayers)} real ${
    realPlayers === 1 ? 'player' : 'players'
  }`;
}

export function MatchesProvider({ children }: { children: ReactNode }) {
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [imports, setImports] = useState<ImportItem[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [autoRefreshRemaining, setAutoRefreshRemaining] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    api
      .listMatches()
      .then((list) => {
        if (cancelled) return;
        setMatches(list);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(friendlyError(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
    },
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const list = await api.listMatches();
      setMatches(list);
      setLoadError(null);
      setDataVersion((version) => version + 1);
    } catch (error) {
      setLoadError(friendlyError(error));
    }
  }, []);

  const toggleAutoRefresh = useCallback(() => {
    setAutoRefresh((enabled) => !enabled);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, autoRefresh ? '1' : '0');
    } catch {
      // Ignore storage failures (private mode / blocked storage).
    }
  }, [autoRefresh]);

  useEffect(() => {
    if (!autoRefresh) {
      setAutoRefreshRemaining(0);
      return;
    }
    let nextRefreshAt = Date.now() + AUTO_REFRESH_INTERVAL_MS;
    setAutoRefreshRemaining(Math.round(AUTO_REFRESH_INTERVAL_MS / 1000));
    void refresh();
    const timer = window.setInterval(() => {
      const remainingMs = nextRefreshAt - Date.now();
      if (remainingMs <= 0) {
        nextRefreshAt = Date.now() + AUTO_REFRESH_INTERVAL_MS;
        setAutoRefreshRemaining(Math.round(AUTO_REFRESH_INTERVAL_MS / 1000));
        void refresh();
      } else {
        setAutoRefreshRemaining(Math.max(1, Math.ceil(remainingMs / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refresh]);

  const pickFiles = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const scheduleDismiss = useCallback((id: string, delay: number) => {
    const timer = window.setTimeout(() => {
      setImports((prev) => prev.filter((item) => item.id !== id));
      timersRef.current = timersRef.current.filter((t) => t !== timer);
    }, delay);
    timersRef.current.push(timer);
  }, []);

  const dismissImport = useCallback((id: string) => {
    setImports((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const importFiles = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const id = nextImportId();
        setImports((prev) => [
          ...prev,
          { id, fileName: file.name || 'replay.replay', status: 'queued', message: 'Waiting in queue…' },
        ]);

        // Upload and decode one at a time so the decoder never fights itself.
        queueRef.current = queueRef.current.then(async () => {
          const update = (status: ImportStatus, message: string) => {
            setImports((prev) => prev.map((item) => (item.id === id ? { ...item, status, message } : item)));
          };

          update('uploading', 'Decoding replay…');
          try {
            if (!file.name.toLowerCase().endsWith('.replay')) {
              throw new Error('Only .replay files can be imported.');
            }
            if (file.size === 0) {
              throw new Error('That file is empty.');
            }

            const { match, duplicate, reparsed } = await api.importReplay(file);

            if (!duplicate) {
              setMatches((prev) => sortByNewest([match, ...(prev ?? []).filter((m) => m.id !== match.id)]));
              setLoadError(null);
            }

            update(
              duplicate ? 'duplicate' : 'done',
              duplicate
                ? 'Already in your library — nothing changed.'
                : reparsed
                  ? `Re-analysed with upload version ${match.uploadVersion ?? '?'} — ${lobbySummary(match)}`
                  : lobbySummary(match),
            );
            scheduleDismiss(id, duplicate ? 5000 : 8000);
          } catch (error) {
            update('error', friendlyError(error));
          }
        });
      }
    },
    [scheduleDismiss],
  );

  const removeMatch = useCallback(async (id: string) => {
    await api.deleteMatch(id);
    setMatches((prev) => (prev ? prev.filter((match) => match.id !== id) : prev));
  }, []);

  const value = useMemo<MatchesContextValue>(
    () => ({
      matches,
      loadError,
      imports,
      pickFiles,
      importFiles,
      dismissImport,
      removeMatch,
      refresh,
      autoRefresh,
      autoRefreshRemaining,
      toggleAutoRefresh,
      dataVersion,
    }),
    [
      matches,
      loadError,
      imports,
      pickFiles,
      importFiles,
      dismissImport,
      removeMatch,
      refresh,
      autoRefresh,
      autoRefreshRemaining,
      toggleAutoRefresh,
      dataVersion,
    ],
  );

  return (
    <MatchesContext.Provider value={value}>
      {children}
      <input
        ref={inputRef}
        className="visually-hidden-input"
        type="file"
        accept=".replay"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length > 0) importFiles(files);
        }}
      />
    </MatchesContext.Provider>
  );
}
