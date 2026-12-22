import { formatCount, type GameDevice } from '../lib/format';
import type { DeviceBreakdown } from '../types';
import { DeviceGlyph } from './DeviceIcon';

const DEVICE_ORDER: { device: GameDevice; label: string }[] = [
  { device: 'console', label: 'Console' },
  { device: 'pc', label: 'PC' },
  { device: 'mobile', label: 'Mobile' },
];

interface PlayerDevicesProps {
  counts: DeviceBreakdown;
}

/** Upper-right card summary: all real players (you, teammates and opponents) by device group. */
export function PlayerDevices({ counts }: PlayerDevicesProps) {
  const summary = DEVICE_ORDER.map(({ device, label }) => `${formatCount(counts[device])} ${label}`).join(
    ', ',
  );
  return (
    <div
      className="match-devices"
      role="img"
      aria-label={`Real players by device (you, teammates and opponents): ${summary}`}
    >
      {DEVICE_ORDER.map(({ device, label }) => (
        <span
          key={device}
          className={`match-device match-device--${device}`}
          title={`${formatCount(counts[device])} ${label} ${counts[device] === 1 ? 'player' : 'players'}`}
        >
          <span className={`device-icon device-icon--${device}`} aria-hidden="true">
            <DeviceGlyph device={device} size={12} />
          </span>
          <strong className="match-device-count">{formatCount(counts[device])}</strong>
        </span>
      ))}
    </div>
  );
}
