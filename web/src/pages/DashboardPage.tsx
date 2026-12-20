import { ArrowRight, Bot, FolderOpen, Layers, ShieldCheck, Trophy, Upload, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FilePath, pathWithBreaks } from '../components/FilePath';
import { MatchCard } from '../components/MatchCard';
import { OnboardingCard } from '../components/OnboardingCard';
import { StatCard } from '../components/StatCard';
import { ErrorState, PageSkeleton } from '../components/States';
import { useMatches } from '../lib/MatchesContext';
import { useTitle } from '../lib/useTitle';
import { formatCount, formatPercent, formatTotalTime } from '../lib/format';

export function DashboardPage() {
  useTitle('Dashboard · DropLens');
  const { matches, loadError, refresh, pickFiles } = useMatches();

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
