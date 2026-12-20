import { CalendarDays, ChevronRight, Clock3, Monitor, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatCount, formatDuration, formatPlayedAt, platformLabel } from '../lib/format';
import type { MatchSummary } from '../types';
import { LobbyBar } from './LobbyBar';

interface MatchCardProps {
  match: MatchSummary;
}

export function MatchCard({ match }: MatchCardProps) {
  const { result, lobby, playlist } = match;
  const platform = platformLabel(match.owner?.platform ?? match.build.platform);
  const placement = result.placement !== null ? `#${result.placement}` : '—';

  return (
    <Link
      to={`/matches/${match.id}`}
      className={`match-card${result.victory ? ' match-card--win' : ''}`}
      aria-label={`${result.victory ? 'Victory Royale. ' : ''}${playlist.label}. ${formatCount(
        lobby.realPlayers,
      )} real players and ${formatCount(lobby.bots)} bots. Open match report.`}
    >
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
        </div>
        <LobbyBar real={lobby.realPlayers} bots={lobby.bots} />
      </div>

      <div className="match-side">
        <div className="match-elim">
          <strong>{result.eliminations ?? '—'}</strong>
          <span>Eliminations</span>
        </div>
        <ChevronRight className="match-chevron" size={20} aria-hidden="true" />
      </div>
    </Link>
  );
}
