import { formatCount } from '../lib/format';

interface LobbyDonutProps {
  real: number;
  bots: number;
}

export function LobbyDonut({ real, bots }: LobbyDonutProps) {
  const total = real + bots;
  const size = 172;
  const stroke = 15;
  const center = size / 2;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const realShare = total > 0 ? real / total : 0;
  const botShare = total > 0 ? bots / total : 0;

  // Leave a small visual gap between the two arcs when both are present.
  const hasBoth = real > 0 && bots > 0;
  const gap = hasBoth ? 5 : 0;
  const realLength = real > 0 ? Math.max(realShare * circumference - gap / 2, 0.75) : 0;
  const botLength = bots > 0 ? Math.max(botShare * circumference - gap / 2, 0.75) : 0;
  const botStart = realShare * circumference + (hasBoth ? gap / 2 : 0);

  const description = `${formatCount(real)} real players and ${formatCount(bots)} bots`;

  return (
    <div className="donut" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={description}>
        <circle cx={center} cy={center} r={radius} fill="none" stroke="rgba(255,255,255,.06)" strokeWidth={stroke} />
        <g transform={`rotate(-90 ${center} ${center})`}>
          {real > 0 && (
            <circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="var(--real)"
              strokeWidth={stroke}
              strokeDasharray={`${realLength} ${circumference - realLength}`}
              strokeDashoffset={0}
            />
          )}
          {bots > 0 && (
            <circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="var(--bot)"
              strokeWidth={stroke}
              strokeDasharray={`${botLength} ${circumference - botLength}`}
              strokeDashoffset={-botStart}
            />
          )}
        </g>
      </svg>
      <div className="donut-center">
        <strong>{formatCount(total)}</strong>
        <span>{total === 1 ? 'player tracked' : 'players tracked'}</span>
      </div>
    </div>
  );
}
