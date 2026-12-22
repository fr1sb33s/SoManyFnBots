import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  ChevronDown,
  CircleAlert,
  Clock3,
  Crosshair,
  FileText,
  Flame,
  Hammer,
  Handshake,
  Monitor,
  RefreshCw,
  Route as RouteIcon,
  Search,
  ShieldAlert,
  Skull,
  Star,
  Target,
  Trash2,
  TreePine,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { EliminatorTypeIcon } from '../components/EliminatorTypeIcon';
import { LobbyDonut } from '../components/LobbyDonut';
import { PlayerLink } from '../components/PlayerLink';
import { PageSkeleton } from '../components/States';
import { ApiError, api, friendlyError } from '../lib/api';
import { PLAYER_KIND_LABEL } from '../lib/labels';
import { useMatches } from '../lib/MatchesContext';
import { useTitle } from '../lib/useTitle';
import {
  formatAccuracy,
  formatCount,
  formatDistance,
  formatDuration,
  formatFullDate,
  initials,
  platformLabel,
} from '../lib/format';
import type { MatchDetail } from '../types';

type RosterTab = 'real' | 'bots';

function shareLabel(part: number, whole: number): string {
  if (whole <= 0) return '—';
  const pct = (part / whole) * 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

export function MatchPage() {
  const { id } = useParams<{ id: string }>();
  const { removeMatch, dataVersion } = useMatches();
  const navigate = useNavigate();

  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [error, setError] = useState<{ message: string; status: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<RosterTab>('real');
  const [rosterQuery, setRosterQuery] = useState('');
  const [showEliminations, setShowEliminations] = useState(false);

  useTitle(
    match
      ? `${
          match.result.victory
            ? 'Victory Royale'
            : match.result.placement !== null
              ? `#${match.result.placement} finish`
              : match.playlist.label
        } · So Many Fn Bots`
      : 'Match report · So Many Fn Bots',
  );

  useEffect(() => {
    if (!id) {
      setError({ message: 'No match was specified.', status: 400 });
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setActionError(null);
    setTab('real');
    setRosterQuery('');
    setShowEliminations(false);

    api
      .getMatch(id)
      .then((data) => {
        if (cancelled) return;
        setMatch(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMatch(null);
        setError({
          message: friendlyError(err),
          status: err instanceof ApiError ? err.status : 0,
        });
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  // Auto-refresh: silently reload the open match report when dataVersion ticks.
  useEffect(() => {
    if (!id || dataVersion === 0) return;
    let cancelled = false;
    api
      .getMatch(id)
      .then((data) => {
        if (cancelled) return;
        setMatch(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setMatch(null);
          setError({ message: friendlyError(err), status: 404 });
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [id, dataVersion]);

  const handleDelete = async () => {
    if (!match) return;
    const confirmed = window.confirm(
      'Delete this match from your So Many Fn Bots library? The original .replay file is not touched.',
    );
    if (!confirmed) return;

    setDeleting(true);
    setActionError(null);
    try {
      await removeMatch(match.id);
      navigate('/matches');
    } catch (err) {
      setActionError(friendlyError(err));
      setDeleting(false);
    }
  };

  if (loading) return <PageSkeleton variant="detail" />;

  if (error || !match) {
    const notFound = error?.status === 404;
    return (
      <div className="page">
        <Link to="/matches" className="back-link">
          <ArrowLeft size={15} aria-hidden="true" />
          All matches
        </Link>
        <div className="state-card" role="alert">
          <div className="state-icon" aria-hidden="true">
            <CircleAlert size={24} />
          </div>
          <h2>{notFound ? 'Match not found' : 'Could not load this match'}</h2>
          <p>
            {notFound
              ? 'It may have been deleted from your library.'
              : (error?.message ?? 'Unknown error. Check that the local server is running.')}
          </p>
          <div className="state-actions">
            {!notFound && (
              <button type="button" className="btn" onClick={() => setReloadKey((key) => key + 1)}>
                <RefreshCw size={15} aria-hidden="true" />
                Try again
              </button>
            )}
            <Link to="/matches" className="btn">
              Back to matches
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { lobby, owner, stats, result, playlist, build, eliminatedBy } = match;
  const favoritePlayers = match.favoritePlayers ?? [];
  const favoriteIds = new Set(favoritePlayers.map((favorite) => favorite.playerId));
  const ownerTeam = owner?.teamIndex ?? null;
  const tracked = lobby.tracked;
  const platform = platformLabel(owner?.platform ?? build.platform);
  const declaredGap = lobby.declaredMaxPlayers !== null && lobby.declaredMaxPlayers !== tracked;

  const realPlayers = match.players
    .filter((player) => !player.isBot)
    .sort((a, b) => {
      if (a.isReplayOwner !== b.isReplayOwner) return a.isReplayOwner ? -1 : 1;
      const aIsMate = ownerTeam !== null && a.teamIndex === ownerTeam;
      const bIsMate = ownerTeam !== null && b.teamIndex === ownerTeam;
      if (aIsMate !== bIsMate) return aIsMate ? -1 : 1;
      const placeA = a.placement ?? Number.POSITIVE_INFINITY;
      const placeB = b.placement ?? Number.POSITIVE_INFINITY;
      if (placeA !== placeB) return placeA - placeB;
      if ((a.kills ?? -1) !== (b.kills ?? -1)) return (b.kills ?? -1) - (a.kills ?? -1);
      return a.name.localeCompare(b.name);
    });
  const botPlayers = match.players.filter((player) => player.isBot);
  const activePlayers = tab === 'real' ? realPlayers : botPlayers;
  const normalizedQuery = rosterQuery.trim().toLowerCase();
  const visiblePlayers = normalizedQuery
    ? activePlayers.filter(
        (player) =>
          player.name.toLowerCase().includes(normalizedQuery) ||
          (platformLabel(player.platform) ?? '').toLowerCase().includes(normalizedQuery),
      )
    : activePlayers;

  const metrics = stats
    ? [
        { icon: <Crosshair size={17} />, label: 'Eliminations', value: formatCount(stats.eliminations), action: true },
        { icon: <Flame size={17} />, label: 'Damage to players', value: formatCount(stats.damageToPlayers) },
        { icon: <Target size={17} />, label: 'Accuracy', value: formatAccuracy(stats.accuracy) },
        { icon: <Handshake size={17} />, label: 'Assists', value: formatCount(stats.assists) },
        { icon: <ShieldAlert size={17} />, label: 'Damage taken', value: formatCount(stats.damageTaken) },
        { icon: <Hammer size={17} />, label: 'Damage to structures', value: formatCount(stats.damageToStructures) },
        { icon: <TreePine size={17} />, label: 'Materials gathered', value: formatCount(stats.materialsGathered) },
        { icon: <Wrench size={17} />, label: 'Materials used', value: formatCount(stats.materialsUsed) },
        { icon: <RouteIcon size={17} />, label: 'Distance traveled', value: formatDistance(stats.totalTraveled) },
      ]
    : [];

  const eliminationData = match.eliminations;
  const hasEliminationData = Array.isArray(eliminationData);
  const eliminations = eliminationData ?? [];
  const kindCounts = {
    bot: eliminations.filter((entry) => entry.victimKind === 'bot').length,
    real: eliminations.filter((entry) => entry.victimKind === 'real').length,
    npc: eliminations.filter((entry) => entry.victimKind === 'npc').length,
  };
  const eliminationSummary = [
    kindCounts.bot > 0 ? `${formatCount(kindCounts.bot)} ${kindCounts.bot === 1 ? 'bot' : 'bots'}` : null,
    kindCounts.real > 0
      ? `${formatCount(kindCounts.real)} real ${kindCounts.real === 1 ? 'player' : 'players'}`
      : null,
    kindCounts.npc > 0 ? `${formatCount(kindCounts.npc)} ${kindCounts.npc === 1 ? 'NPC' : 'NPCs'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const reportedEliminations = stats ? stats.eliminations : (owner?.kills ?? null);
  const eliminationCountMismatch =
    hasEliminationData &&
    reportedEliminations !== null &&
    eliminations.length > 0 &&
    reportedEliminations !== eliminations.length;
  const toggleEliminations = () => setShowEliminations((open) => !open);

  return (
    <div className="page">
      <div className="detail-nav">
        <Link to="/matches" className="back-link">
          <ArrowLeft size={15} aria-hidden="true" />
          All matches
        </Link>
        <button type="button" className="btn btn-ghost-danger" onClick={handleDelete} disabled={deleting}>
          <Trash2 size={15} aria-hidden="true" />
          {deleting ? 'Deleting…' : 'Delete match'}
        </button>
      </div>

      {actionError && (
        <div className="inline-error" role="alert">
          {actionError}
        </div>
      )}

      <header className={`detail-hero${result.victory ? ' detail-hero--win' : ''}`}>
        <div className="detail-hero-main">
          <p className="eyebrow">{formatFullDate(match.playedAt)}</p>
          <h1>
            {result.victory
              ? 'Victory Royale'
              : result.placement !== null
                ? `#${result.placement} finish`
                : playlist.label}
          </h1>
          <p className="page-sub">
            {playlist.label}
            {owner && (
              <>
                {' · '}
                <PlayerLink name={owner.name} />
              </>
            )}
            {match.map ? ` · ${match.map}` : ''}
          </p>
          {favoritePlayers.length > 0 && (
            <div className="hero-favorite">
              <Star size={14} aria-hidden="true" />
              <span>{favoritePlayers.length === 1 ? 'Favorite in lobby:' : 'Favorites in lobby:'}</span>
              {favoritePlayers.map((favorite, index) => (
                <span key={favorite.playerId}>
                  {index > 0 ? ', ' : ''}
                  <PlayerLink name={favorite.name} />
                </span>
              ))}
            </div>
          )}
          {!result.victory && eliminatedBy && (
            <div className="hero-killer">
              <Skull size={15} aria-hidden="true" />
              <span>Eliminated by</span>
              {eliminatedBy.kind === 'real' ? (
                <PlayerLink name={eliminatedBy.name} showIcon />
              ) : (
                <strong title={eliminatedBy.name}>{eliminatedBy.name}</strong>
              )}
              <EliminatorTypeIcon kind={eliminatedBy.kind} platform={eliminatedBy.platform} />
              {eliminatedBy.time && <span className="hero-killer-time">at {eliminatedBy.time}</span>}
            </div>
          )}
          {!result.victory && result.placement !== null && !eliminatedBy && (
            <div className="hero-killer hero-killer--unknown">
              <Skull size={15} aria-hidden="true" />
              <span>
                {eliminatedBy === undefined
                  ? 'Eliminator not recorded — re-import this match to see who eliminated you.'
                  : 'No player eliminator recorded for this match.'}
              </span>
            </div>
          )}
          <div className="hero-meta">
            <span className="meta-pill">
              <Clock3 size={13} aria-hidden="true" />
              {formatDuration(match.durationMs)}
            </span>
            {platform && (
              <span className="meta-pill">
                <Monitor size={13} aria-hidden="true" />
                {platform}
              </span>
            )}
            {(build.release || build.branch) && (
              <span className="meta-pill">
                <Zap size={13} aria-hidden="true" />
                {build.release ? `Build ${build.release}` : build.branch}
              </span>
            )}
            <span className="meta-pill" title={match.sourceFile}>
              <FileText size={13} aria-hidden="true" />
              {match.sourceFile}
            </span>
          </div>
        </div>

        <div className="hero-side">
          <div className={`hero-result${result.victory ? ' hero-result--win' : ''}`}>
            <strong>{result.placement !== null ? `#${result.placement}` : '—'}</strong>
            <span>{result.victory ? 'Victory' : 'Placement'}</span>
          </div>
        </div>
      </header>

      <div className="detail-grid">
        <section className="panel lobby-panel" aria-labelledby="lobby-heading">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Lobby composition</p>
              <h2 id="lobby-heading">Bots vs real players</h2>
            </div>
            <span className="badge badge-neutral">{formatCount(tracked)} tracked</span>
          </div>

          <div className="lobby-visual">
            <LobbyDonut real={lobby.realPlayers} bots={lobby.bots} />
            <div className="lobby-legend">
              <div className="legend-row legend-row--real">
                <span className="legend-dot legend-dot--real" aria-hidden="true" />
                <div className="legend-text">
                  <span className="legend-name">Real players</span>
                  <span className="legend-sub">
                    {tracked > 0 ? `${shareLabel(lobby.realPlayers, tracked)} of tracked players` : 'No players tracked'}
                  </span>
                </div>
                <strong className="legend-value">{formatCount(lobby.realPlayers)}</strong>
              </div>

              <div className="legend-row legend-row--bot">
                <span className="legend-dot legend-dot--bot" aria-hidden="true" />
                <div className="legend-text">
                  <span className="legend-name">Bots</span>
                  <span className="legend-sub">
                    {tracked > 0 ? `${shareLabel(lobby.bots, tracked)} of tracked players` : 'No players tracked'}
                  </span>
                </div>
                <strong className="legend-value">{formatCount(lobby.bots)}</strong>
              </div>

              {tracked > 0 && lobby.bots === 0 && (
                <p className="legend-note">No bots were flagged in this replay.</p>
              )}
              {lobby.npcs > 0 && (
                <p className="legend-note">
                  {formatCount(lobby.npcs)} {lobby.npcs === 1 ? 'NPC was' : 'NPCs were'} excluded and not counted as
                  bots (guards, henchmen, bosses and other special AI have no bot ID).
                </p>
              )}
              {lobby.overflow > 0 && (
                <p className="legend-note">
                  {formatCount(lobby.overflow)} extra {lobby.overflow === 1 ? 'entry was' : 'entries were'} excluded
                  from the counted lobby, which is capped at 100 players.
                </p>
              )}
              {declaredGap && (
                <p className="legend-note">
                  The game state lists a {lobby.declaredMaxPlayers}-player lobby; {formatCount(tracked)}{' '}
                  {tracked === 1 ? 'participant remains' : 'participants remain'} in the tracked count.
                </p>
              )}
            </div>
          </div>

          <p className="panel-foot">
            A participant counts as a bot only when the replay marks their player state as AI-controlled (IsBot) and
            gives them a bot ID. Everyone else with a player identity counts as a real player. NPCs and other special
            AI without a bot ID are excluded, and the tracked lobby never exceeds 100 players.
          </p>
        </section>

        <section className="panel stats-panel" aria-labelledby="stats-heading">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Your match</p>
              <h2 id="stats-heading">{owner ? <PlayerLink name={owner.name} /> : 'Performance'}</h2>
            </div>
            {owner && <span className="badge badge-accent">Replay owner</span>}
          </div>

          {stats ? (
            <div className="metric-grid">
              {metrics.map((metric) => {
                const content = (
                  <>
                    <span className="metric-icon" aria-hidden="true">
                      {metric.icon}
                    </span>
                    <div className="metric-text">
                      <span className="metric-value">{metric.value}</span>
                      <span className="metric-label" title={metric.label}>
                        {metric.label}
                      </span>
                    </div>
                  </>
                );
                return metric.action ? (
                  <button
                    type="button"
                    className={`metric metric--action${showEliminations ? ' is-open' : ''}`}
                    onClick={toggleEliminations}
                    aria-expanded={showEliminations}
                    aria-controls="eliminations-panel"
                    title="Show who you eliminated"
                    key={metric.label}
                  >
                    {content}
                    <ChevronDown className="metric-chevron" size={16} aria-hidden="true" />
                  </button>
                ) : (
                  <div className="metric" key={metric.label}>
                    {content}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="stats-empty">
              {owner?.kills != null && (
                <button
                  type="button"
                  className={`fallback-kills fallback-kills--action${showEliminations ? ' is-open' : ''}`}
                  onClick={toggleEliminations}
                  aria-expanded={showEliminations}
                  aria-controls="eliminations-panel"
                  title="Show who you eliminated"
                >
                  <strong>{formatCount(owner.kills)}</strong>
                  <span>eliminations reported in player state</span>
                  <ChevronDown className="metric-chevron" size={16} aria-hidden="true" />
                </button>
              )}
              <p>This replay did not include the match stats event, so damage, accuracy and travel are unavailable.</p>
            </div>
          )}

          {showEliminations && (
            <div className="elim-panel" id="eliminations-panel">
              <div className="elim-head">
                <div>
                  <h3>Who you eliminated</h3>
                  {hasEliminationData && eliminations.length > 0 && (
                    <p className="elim-summary">{eliminationSummary}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="elim-close"
                  onClick={() => setShowEliminations(false)}
                  aria-label="Close elimination details"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              {!hasEliminationData ? (
                <p className="elim-empty">
                  Elimination details weren’t recorded for this match. It was imported before this feature existed —
                  delete and re-import the replay to see who you eliminated.
                </p>
              ) : eliminations.length === 0 ? (
                <p className="elim-empty">No eliminations were recorded for you in this replay.</p>
              ) : (
                <ul className="elim-list">
                  {eliminations.map((elimination, index) => (
                    <li
                      className="elim-row"
                      key={`${elimination.time ?? 'time'}-${elimination.elapsedMs ?? index}-${index}`}
                    >
                      <span className="elim-time">{elimination.time ?? '—'}</span>
                      <span
                        className={`avatar${
                          elimination.victimKind === 'bot'
                            ? ' avatar--bot'
                            : elimination.victimKind === 'npc'
                              ? ' avatar--npc'
                              : ''
                        }`}
                        aria-hidden="true"
                      >
                        {elimination.victimKind === 'real' ? (
                          initials(elimination.victimName)
                        ) : (
                          <Bot size={15} />
                        )}
                      </span>
                      <span className="elim-victim" title={elimination.victimName}>
                        {elimination.victimKind === 'real' ? (
                          <PlayerLink name={elimination.victimName} />
                        ) : (
                          elimination.victimName
                        )}
                      </span>
                      <span className={`role-badge role-badge--${elimination.victimKind}`}>
                        {PLAYER_KIND_LABEL[elimination.victimKind]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {eliminationCountMismatch && (
                <p className="elim-note">
                  The match reports {formatCount(reportedEliminations ?? 0)}{' '}
                  {reportedEliminations === 1 ? 'elimination' : 'eliminations'}; {formatCount(eliminations.length)}{' '}
                  {eliminations.length === 1 ? 'finish is' : 'finishes are'} listed from the replay’s elimination
                  events.
                </p>
              )}
              {hasEliminationData && eliminations.length > 0 && (
                <p className="elim-note">
                  Finished eliminations from the replay’s elimination events; knockdowns that were not finished are not
                  listed.
                </p>
              )}
            </div>
          )}
        </section>

        <section className="panel roster-panel" aria-labelledby="roster-heading">
          <div className="panel-head roster-head">
            <div>
              <p className="eyebrow">Who was in the lobby</p>
              <h2 id="roster-heading">Player roster</h2>
            </div>

            <div className="roster-controls">
              <div className="segmented" role="group" aria-label="Choose roster group">
                <button
                  type="button"
                  className={`seg-real${tab === 'real' ? ' is-active' : ''}`}
                  aria-pressed={tab === 'real'}
                  onClick={() => setTab('real')}
                >
                  Real players <span className="seg-count">{realPlayers.length}</span>
                </button>
                <button
                  type="button"
                  className={`seg-bot${tab === 'bots' ? ' is-active' : ''}`}
                  aria-pressed={tab === 'bots'}
                  onClick={() => setTab('bots')}
                >
                  Bots <span className="seg-count">{botPlayers.length}</span>
                </button>
              </div>

              <div className="search-box roster-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={rosterQuery}
                  onChange={(event) => setRosterQuery(event.target.value)}
                  placeholder={tab === 'real' ? 'Search real players…' : 'Search bots…'}
                  aria-label="Search roster"
                />
              </div>
            </div>
          </div>

          <div className="roster-scroll">
            {visiblePlayers.length === 0 ? (
              <div className="roster-empty">
                {activePlayers.length === 0
                  ? tab === 'real'
                    ? 'No real players were found in this replay.'
                    : 'No bots were flagged in this lobby.'
                  : 'No players match your search.'}
              </div>
            ) : (
              <table className="roster-table">
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">Team</th>
                    <th scope="col">Placement</th>
                    <th scope="col" className="num">
                      Eliminations
                    </th>
                    <th scope="col">Platform</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePlayers.map((player) => {
                    const playerPlatform = platformLabel(player.platform);
                    const isFavorite =
                      !player.isBot && player.playerId != null && favoriteIds.has(player.playerId);
                    const isTeammate =
                      !player.isBot &&
                      !player.isReplayOwner &&
                      ownerTeam !== null &&
                      player.teamIndex === ownerTeam;
                    const rowClass = [
                      player.isReplayOwner ? 'is-owner' : '',
                      isTeammate ? 'is-teammate' : '',
                      isFavorite ? 'is-favorite' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <tr key={player.id} className={rowClass || undefined}>
                        <td>
                          <div className="player-cell">
                            <span className={`avatar${player.isBot ? ' avatar--bot' : ''}`} aria-hidden="true">
                              {player.isBot ? <Bot size={15} /> : initials(player.name)}
                            </span>
                            {player.isBot ? (
                              <span className="player-name" title={player.name}>
                                {player.name}
                              </span>
                            ) : (
                              <PlayerLink name={player.name} className="player-name" />
                            )}
                            {player.isReplayOwner && <span className="badge badge-accent badge-xs">You</span>}
                            {isTeammate && <span className="badge badge-teammate badge-xs">Teammate</span>}
                            {isFavorite && (
                              <span className="badge badge-favorite badge-xs">
                                <Star size={10} aria-hidden="true" />
                                Favorite
                              </span>
                            )}
                          </div>
                        </td>
                        <td>{player.teamIndex !== null ? `Team ${player.teamIndex}` : '—'}</td>
                        <td>{player.placement !== null ? `#${player.placement}` : '—'}</td>
                        <td className="num">{player.kills !== null ? formatCount(player.kills) : '—'}</td>
                        <td>{playerPlatform ? <span className="platform-chip">{playerPlatform}</span> : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <p className="panel-foot">
            A dash means the replay did not report that value for the player. Real players are listed with you first, then
            your teammates, then by placement; bots by eliminations. NPCs and extra entries beyond the 100-player cap are
            not listed.
          </p>
        </section>
      </div>
    </div>
  );
}
