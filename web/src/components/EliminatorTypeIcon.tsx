import { UserRound } from 'lucide-react';
import { deviceForPlatform } from '../lib/format';
import type { EliminationVictimKind } from '../types';
import { DeviceIcon } from './DeviceIcon';
import { RobotIcon } from './RobotIcon';

/**
 * Compact icon replacing the old "Real player / Bot / NPC" text badge on the
 * Eliminated by line: device icon for real players (PC/console/mobile, with a
 * person fallback when the platform is unknown), robot icon for bots/NPCs.
 */
export function EliminatorTypeIcon({
  kind,
  platform,
}: {
  kind: EliminationVictimKind;
  platform?: string | null;
}) {
  if (kind === 'real') {
    if (deviceForPlatform(platform)) return <DeviceIcon platform={platform} />;
    return (
      <span className="device-icon device-icon--real" role="img" aria-label="Real player" title="Real player">
        <UserRound size={12} aria-hidden="true" />
      </span>
    );
  }
  const label = kind === 'npc' ? 'NPC' : 'Bot';
  return (
    <span
      className={`device-icon device-icon--${kind === 'npc' ? 'npc' : 'robot'}`}
      role="img"
      aria-label={`${label} eliminated you`}
      title={`${label} eliminated you`}
    >
      <RobotIcon size={13} />
    </span>
  );
}
