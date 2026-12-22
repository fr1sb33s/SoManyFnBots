import { RobotIcon } from './RobotIcon';

/**
 * Badge of shame shown when a player's only eliminations that match were bots.
 * A small custom robot SVG, intentionally styled like a warning badge.
 */
export function RobotShameBadge() {
  return (
    <span
      className="robot-shame"
      role="img"
      aria-label="Only bots eliminated — badge of shame"
      title="Only bots eliminated — badge of shame"
    >
      <RobotIcon size={15} />
    </span>
  );
}
