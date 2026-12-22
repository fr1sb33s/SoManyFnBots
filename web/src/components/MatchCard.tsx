import { CalendarDays, ChevronRight, Clock3, Monitor, Skull, Star, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatCount, formatDuration, formatPlayedAt, platformLabel } from '../lib/format';
import type { EliminationCounts, MatchSummary } from '../types';
import { EliminationSplit } from './EliminationSplit';
import { EliminatorTypeIcon } from './EliminatorTypeIcon';
import { LobbyBar } from './LobbyBar';
import { OpponentDevices } from './OpponentDevices';
import { RobotShameBadge } from './RobotShameBadge';
import { PlayerLink } from './PlayerLink';

interface MatchCardProps {
  match: MatchSummary;
}

export function MatchCard({ match }: MatchCardProps) {
  const { result, lobby, playlist, eliminatedBy, eliminationBreakdown, opponentDevices, favoritePlayers } =
    match;
  const platform = platformLabel(match.owner?.platform ?? match.build.platform);
  const placement = result.placement !== null ? `#${result.placement}` : '—';
  const showEliminator = !result.victory && eliminatedBy != null;
  const ownerCounts = eliminationBreakdown?.owner;
  const teammates = eliminationBreakdown?.teammates ?? [];
  const ownerTotal = ownerCounts
    ? ownerCounts.real + ownerCounts.bots + ownerCounts.npcs
    : (result.eliminations ?? null);
  const botsOnly = (counts: EliminationCounts | undefined): boolean =>
    counts !== undefined && counts.bots > 0 && counts.real === 0 && counts.npcs === 0;

  return (
    <article className={`match-card${result.victory ? ' match-card--win' : ''}`}>
      <Link
        to={`/matches/${match.id}`}
        className="match-card-overlay"
        aria-label={`${result.victory ? 'Victory Royale. ' : ''}${playlist.label}. ${formatCount(
          lobby.realPlayers,
        )} real players and ${formatCount(lobby.bots)} bots.${
          showEliminator && eliminatedBy ? ` Eliminated by ${eliminatedBy.name}.` : ''
        } Open match report.`}
      />
      <div className="match-rank">
        <span className="match-rank-label">Placement</span>
        <span className="match-rank-value">
          {result.victory && <Trophy size={21} aria-hidden="true" />}
          {placement}
        </span>
      </div>

      <div className="match-body">
        <div className="match-head">
          <div className="match-title-row">
            <h3 className="match-title">{playlist.label}</h3>
            {result.victory && <span className="badge badge-win">Victory Royale</span>}
            {lobby.tracked > 0 && lobby.bots === 0 && <span className="badge badge-neutral">No bots flagged</span>}
            {favoritePlayers && favoritePlayers.length > 0 && (
              <span
                className="badge badge-favorite"
                title={favoritePlayers.map((favorite) => favorite.name).join(', ')}
              >
                <Star size={11} aria-hidden="true" />
                <span className="badge-favorite-text">
                  {favoritePlayers.length === 1 ? favoritePlayers[0].name : `${favoritePlayers.length} favorites`}
                </span>
              </span>
            )}
          </div>
          <div className="match-meta">
            <CalendarDays size={13} aria-hidden="true" />
            <span>{formatPlayedAt(match.playedAt)}</span>
            <span className="sep" aria-hidden="true" />
            <Clock3 size={13} aria-hidden="true" />
            <span>{formatDuration(match.durationMs)}</span>
            {platform && (
              <>
                <span className="sep" aria-hidden="true" />
                <Monitor size={13} aria-hidden="true" />
                <span>{platform}</span>
              </>
            )}
          </div>
          {showEliminator && eliminatedBy && (
            <div className="match-killer">
              <Skull size={13} aria-hidden="true" />
              <span>Eliminated by</span>
              {eliminatedBy.kind === 'real' ? (
                <PlayerLink name={eliminatedBy.name} />
              ) : (
                <strong title={eliminatedBy.name}>{eliminatedBy.name}</strong>
              )}
              <EliminatorTypeIcon kind={eliminatedBy.kind} platform={eliminatedBy.platform} />
              {eliminatedBy.time && <span className="match-killer-time">at {eliminatedBy.time}</span>}
            </div>
          )}
        </div>
        <LobbyBar real={lobby.realPlayers} bots={lobby.bots} />
        {teammates.length > 0 && (
          <div className="match-teammates" aria-label="Teammate eliminations">
            <span className="match-teammates-label">Teammates</span>
            {teammates.map((mate, index) => (
              <span className="teammate-elim" key={mate.playerId ?? `${mate.name}-${index}`}>
                <span className="teammate-elim-name" title={mate.name}>
                  {mate.name}
                </span>
                <EliminationSplit counts={mate} />
                {botsOnly(mate) && <RobotShameBadge />}
              </span>
            ))}
          </div>
        )}
      </div>

      {opponentDevices && (
        <div className="match-corner">
          <OpponentDevices counts={opponentDevices} />
        </div>
      )}

      <div className="match-side">
        <div className="match-elim">
          <span className="match-elim-value">
            <strong>{ownerTotal ?? '—'}</strong>
            {botsOnly(ownerCounts) && <RobotShameBadge />}
          </span>
          <span className="match-elim-label">Eliminations</span>
          {ownerCounts && <EliminationSplit counts={ownerCounts} className="match-elim-split" />}
        </div>
        <ChevronRight className="match-chevron" size={20} aria-hidden="true" />
      </div>
    </article>
  );
}
