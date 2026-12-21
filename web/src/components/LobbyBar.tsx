import { formatCount } from '../lib/format';

interface LobbyBarProps {
  real: number;
  bots: number;
}

/**
 * The signature element of So Many Fn Bots: a single bar that shows how many real
 * players and how many bots were in the lobby, with both counts always visible.
 */
export function LobbyBar({ real, bots }: LobbyBarProps) {
  const total = real + bots;
  const realPct = total > 0 ? (real / total) * 100 : 0;
  const botPct = total > 0 ? 100 - realPct : 0;

  return (
    <div className="lobby">
      <div className="lobby-labels">
        <span className="lobby-label lobby-label--real">
          <span className="dot dot--real" aria-hidden="true" />
          Real players <strong>{formatCount(real)}</strong>
          <span className="lobby-pct">{total > 0 ? `${Math.round(realPct)}%` : '—'}</span>
        </span>
        <span className="lobby-label lobby-label--bot">
          <span className="lobby-pct">{total > 0 ? `${Math.round(botPct)}%` : '—'}</span>
          <strong>{formatCount(bots)}</strong> Bots
          <span className="dot dot--bot" aria-hidden="true" />
        </span>
      </div>
      <div
        className="lobby-track"
        role="img"
        aria-label={`${formatCount(real)} real players and ${formatCount(bots)} bots`}
      >
        {real > 0 && <span className="lobby-seg lobby-seg--real" style={{ width: `${realPct}%` }} />}
        {bots > 0 && <span className="lobby-seg lobby-seg--bot" style={{ width: `${botPct}%` }} />}
      </div>
    </div>
  );
}
