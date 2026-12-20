import { useEffect, useState } from 'react';
import { ArrowRight, Bot, FolderOpen, Layers, ShieldCheck, Swords, Trophy, Upload, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FilePath, pathWithBreaks } from '../components/FilePath';
import { MatchCard } from '../components/MatchCard';
import { OnboardingCard } from '../components/OnboardingCard';
import { StatCard } from '../components/StatCard';
import { ErrorState, PageSkeleton } from '../components/States';
import { api, friendlyError } from '../lib/api';
import { useMatches } from '../lib/MatchesContext';
import { useTitle } from '../lib/useTitle';
import { formatCount, formatPercent, formatPlayedAt, formatSeenDate, formatTotalTime, initials } from '../lib/format';
import type { OpponentReport } from '../types';

export function DashboardPage() {
  useTitle('Dashboard · DropLens');
  const { matches, loadError, refresh, pickFiles } = useMatches();
  const [opponentReport, setOpponentReport] = useState<OpponentReport | null>(null);
  const [opponentError, setOpponentError] = useState<string | null>(null);

  useEffect(() => {
    if (matches === null) return;
    let cancelled = false;
    api
      .getOpponents()
      .then((report) => {
        if (cancelled) return;
        setOpponentReport(report);
        setOpponentError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setOpponentError(friendlyError(error));
      });
    return () => {
      cancelled = true;
    };
  }, [matches]);

  if (matches === null && !loadError) return <PageSkeleton variant="dashboard" />;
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
  const total = list.length;

  const totalTracked = list.reduce((sum, match) => sum + match.lobby.tracked, 0);
  const totalBots = list.reduce((sum, match) => sum + match.lobby.bots, 0);
  const totalReal = list.reduce((sum, match) => sum + match.lobby.realPlayers, 0);
  const totalElims = list.reduce((sum, match) => sum + (match.result.eliminations ?? 0), 0);
  const totalDuration = list.reduce((sum, match) => sum + match.durationMs, 0);
  const wins = list.filter((match) => match.result.victory).length;
  const placements = list
    .map((match) => match.result.placement)
    .filter((placement): placement is number => placement !== null);
  const bestPlacement = placements.length > 0 ? Math.min(...placements) : null;
  const overallBotShare = totalTracked > 0 ? totalBots / totalTracked : 0;
  const realPerMatch = total > 0 ? totalReal / total : 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Overview</p>
          <h1>Your match lab</h1>
          <p className="page-sub">
            Decode Fortnite replays and see exactly who was in your lobby — bots, real players, and how you performed.
          </p>
        </div>
        {total > 0 && (
          <button type="button" className="btn btn-primary" onClick={pickFiles}>
            <Upload size={17} aria-hidden="true" />
            Import replays
          </button>
        )}
      </header>

      {total === 0 ? (
        <OnboardingCard />
      ) : (
        <>
          <section className="stats-grid" aria-label="Library overview">
            <StatCard
              icon={<Layers size={16} />}
              label="Matches decoded"
              value={formatCount(total)}
              hint={`${formatCount(totalElims)} eliminations · ${formatTotalTime(totalDuration)} of gameplay`}
              tone="neutral"
            />
            <StatCard
              icon={<Bot size={16} />}
              label="Overall bot share"
              value={formatPercent(overallBotShare, 0)}
              hint={`${formatCount(totalBots)} bots vs ${formatCount(totalReal)} real players`}
              tone="bot"
            />
            <StatCard
              icon={<Users size={16} />}
              label="Real players tracked"
              value={formatCount(totalReal)}
              hint={`${realPerMatch.toFixed(1)} real players per match on average`}
              tone="real"
            />
            <StatCard
              icon={<Trophy size={16} />}
              label="Victories"
              value={formatCount(wins)}
              hint={`${formatPercent(total > 0 ? wins / total : 0, 0)} win rate${
                bestPlacement !== null ? ` · best #${bestPlacement}` : ''
              }`}
              tone="accent"
            />
          </section>

          <div className="dash-grid">
            <section className="panel recent-panel" aria-labelledby="recent-heading">
              <div className="section-head">
                <div>
                  <h2 id="recent-heading">Recent matches</h2>
                  <p>Your latest decoded games, newest first.</p>
                </div>
                <Link to="/matches" className="text-link">
                  View all
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </div>

              <div className="match-list">
                {list.slice(0, 4).map((match) => (
                  <MatchCard key={match.id} match={match} />
                ))}
              </div>

              <button type="button" className="drop-strip" onClick={pickFiles}>
                <Upload size={16} aria-hidden="true" />
                Drop or select more replays to grow your library
              </button>
            </section>

            <aside className="dash-aside">
              <section className="panel opponents-panel" aria-labelledby="opponents-heading">
                <div className="opponents-head">
                  <div>
                    <p className="eyebrow">Rivals</p>
                    <h2 id="opponents-heading">Frequent opponents</h2>
                  </div>
                  <Swords size={18} aria-hidden="true" />
                </div>
                <p className="opponents-sub">Real players you&apos;ve faced most often. Teammates and bots are excluded.</p>

                {opponentError ? (
                  <p className="opponents-empty" role="alert">
                    {opponentError}
                  </p>
                ) : opponentReport === null ? (
                  <p className="opponents-empty">Loading opponents…</p>
                ) : opponentReport.opponents.length === 0 ? (
                  <p className="opponents-empty">
                    {opponentReport.legacyMatches > 0
                      ? 'No opponents with player IDs yet. Older matches need to be re-imported before their opponents can be counted.'
                      : 'No real opponents recorded yet. Import more matches to see who keeps showing up.'}
                  </p>
                ) : (
                  <ol className="opponents-list" aria-label="Most frequent opponents">
                    {opponentReport.opponents.slice(0, 5).map((opponent, index) => (
                      <li className="opponent-row" key={opponent.playerId}>
                        <span className="opponent-rank" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span className="avatar" aria-hidden="true">
                          {initials(opponent.name)}
                        </span>
                        <span className="opponent-info">
                          <span className="opponent-name" title={opponent.name}>
                            {opponent.name}
                          </span>
                          <span className="opponent-last" title={formatPlayedAt(opponent.lastSeen)}>
                            Last seen {formatSeenDate(opponent.lastSeen)}
                          </span>
                        </span>
                        <span
                          className="opponent-count"
                          title={`${formatCount(opponent.matches)} ${
                            opponent.matches === 1 ? 'match' : 'matches'
                          } as opponents`}
                        >
                          {formatCount(opponent.matches)} {opponent.matches === 1 ? 'match' : 'matches'}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}

                {opponentReport && opponentReport.legacyMatches > 0 && (
                  <p className="opponents-note">
                    {formatCount(opponentReport.legacyMatches)} older{' '}
                    {opponentReport.legacyMatches === 1 ? 'match predates' : 'matches predate'} player-ID tracking and{' '}
                    {opponentReport.legacyMatches === 1 ? "isn't" : "aren't"} included. Delete and re-import{' '}
                    {opponentReport.legacyMatches === 1 ? 'it' : 'them'} to count their opponents.
                  </p>
                )}
              </section>

              <section className="panel info-panel">
                <h2>
                  <FolderOpen size={17} aria-hidden="true" />
                  Where are my replays?
                </h2>
                <p>Fortnite keeps its recent replays in the Demos folder:</p>
                <FilePath className="path-block" path="%LOCALAPPDATA%\FortniteGame\Saved\Demos" />
                <p className="small">
                  On macOS: <code>{pathWithBreaks('~/Library/Application Support/Epic/FortniteGame/Saved/Demos')}</code>
                </p>
                <p>Drag a file from that folder onto this window, or use Import replays.</p>
              </section>

              <section className="panel info-panel">
                <h2>
                  <ShieldCheck size={17} aria-hidden="true" />
                  Private by design
                </h2>
                <p>
                  Replays are decoded locally by a .NET helper on this machine. No account, no cloud and nothing sent
                  to a third party.
                </p>
                <h2>
                  <Bot size={17} aria-hidden="true" />
                  How bots are counted
                </h2>
                <p>
                  A participant counts as a bot only when the replay marks their player state as AI-controlled and gives
                  them a bot ID. NPCs, guards, bosses and other special AI have no bot ID, so they are excluded from
                  the lobby. Tracked players never exceed 100 per match.
                </p>
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
