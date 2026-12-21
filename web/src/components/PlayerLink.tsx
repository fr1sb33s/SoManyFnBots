import { ExternalLink } from 'lucide-react';
import { fortniteTrackerProfileUrl } from '../lib/fortniteTracker';

interface PlayerLinkProps {
  name: string;
  className?: string;
  showIcon?: boolean;
}

/** A real-player name linking to a FortniteTracker profile search in a new tab. */
export function PlayerLink({ name, className, showIcon = false }: PlayerLinkProps) {
  const title = `Search ${name} on FortniteTracker (opens in a new tab)`;
  return (
    <a
      className={`player-link${className ? ` ${className}` : ''}`}
      href={fortniteTrackerProfileUrl(name)}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
    >
      {name}
      {showIcon && <ExternalLink size={11} aria-hidden="true" />}
    </a>
  );
}
