import { useState } from 'react';
import { Search, Upload } from 'lucide-react';
import { MatchCard } from '../components/MatchCard';
import { OnboardingCard } from '../components/OnboardingCard';
import { ErrorState, PageSkeleton } from '../components/States';
import { useMatches } from '../lib/MatchesContext';
import { useTitle } from '../lib/useTitle';
import { formatPlayedAt } from '../lib/format';
import type { MatchSummary } from '../types';

type Filter = 'all' | 'wins' | 'bots';

function matchesFilter(match: MatchSummary, filter: Filter): boolean {
  if (filter === 'wins') return match.result.victory;
  if (filter === 'bots') return match.lobby.bots > 0;
  return true;
}

function matchesQuery(match: MatchSummary, query: string): boolean {
  if (!query) return true;
  const haystack = [
    match.playlist.label,
    match.playlist.raw ?? '',
    match.map ?? '',
    match.owner?.name ?? '',
    match.eliminatedBy?.name ?? '',
    ...(match.favoritePlayers?.map((favorite) => favorite.name) ?? []),
    match.sourceFile,
    formatPlayedAt(match.playedAt),
  ];
  return haystack.some((text) => text.toLowerCase().includes(query));
}

export function MatchesPage() {
  useTitle('Matches · So Many Fn Bots');
  const { matches, loadError, refresh, pickFiles } = useMatches();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  if (matches === null && !loadError) return <PageSkeleton variant="matches" />;
  if (matches === null) {
    return (
      <div className="page">
        <ErrorState
          message={loadError ?? 'Unknown error.'}
          onRetry={() => {
            void refresh();
          }}
        />
      </div>
    );
  }

  const list = matches;
  const normalizedQuery = query.trim().toLowerCase();
  const visible = list.filter((match) => matchesFilter(match, filter) && matchesQuery(match, normalizedQuery));
  const wins = list.filter((match) => match.result.victory).length;
  const withBots = list.filter((match) => match.lobby.bots > 0).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Match history</p>
          <h1>Every decoded match</h1>
          <p className="page-sub">
            Each card shows the split between real players and bots in that lobby. Open a match for the full roster and
            your stats.
          </p>
        </div>
        {list.length > 0 && (
          <button type="button" className="btn btn-primary" onClick={pickFiles}>
            <Upload size={17} aria-hidden="true" />
            Import replays
          </button>
        )}
      </header>

      {list.length === 0 ? (
        <OnboardingCard />
      ) : (
        <>
          <div className="toolbar">
            <div className="search-box">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search mode, date, player…"
                aria-label="Search matches"
              />
            </div>

            <div className="chips" role="group" aria-label="Filter matches">
              <button
                type="button"
                className={`chip${filter === 'all' ? ' is-active' : ''}`}
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
              >
                All <span className="chip-count">{list.length}</span>
              </button>
              <button
                type="button"
                className={`chip${filter === 'wins' ? ' is-active' : ''}`}
                aria-pressed={filter === 'wins'}
                onClick={() => setFilter('wins')}
              >
                Victories <span className="chip-count">{wins}</span>
              </button>
              <button
                type="button"
                className={`chip${filter === 'bots' ? ' is-active' : ''}`}
                aria-pressed={filter === 'bots'}
                onClick={() => setFilter('bots')}
              >
                Bots flagged <span className="chip-count">{withBots}</span>
              </button>
            </div>

            <span className="toolbar-note">
              Showing {visible.length} of {list.length}
            </span>
          </div>

          {visible.length === 0 ? (
            <div className="state-card">
              <div className="state-icon state-icon--muted" aria-hidden="true">
                <Search size={22} />
              </div>
              <h2>No matches fit those filters</h2>
              <p>Try a different search or clear the filters to see your whole library again.</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="match-list">
              {visible.map((match) => (
                <MatchCard key={match.id} match={match} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
