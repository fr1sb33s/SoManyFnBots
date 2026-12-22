import { formatCount, type GameDevice } from '../lib/format';
import type { OpponentDeviceCounts } from '../types';
import { DeviceGlyph } from './DeviceIcon';

const DEVICE_ORDER: { device: GameDevice; label: string }[] = [
  { device: 'console', label: 'Console' },
  { device: 'pc', label: 'PC' },
  { device: 'mobile', label: 'Mobile' },
];

interface OpponentDevicesProps {
  counts: OpponentDeviceCounts;
}

/** Upper-right card summary: real opponents by device group (console, PC, mobile). */
export function OpponentDevices({ counts }: OpponentDevicesProps) {
  const summary = DEVICE_ORDER.map(({ device, label }) => `${formatCount(counts[device])} ${label}`).join(
    ', ',
  );
  return (
    <div
      className="match-devices"
      role="img"
      aria-label={`Opponents by device (excluding you and teammates): ${summary}`}
    >
      {DEVICE_ORDER.map(({ device, label }) => (
        <span
          key={device}
          className={`match-device match-device--${device}`}
          title={`${formatCount(counts[device])} ${label} ${counts[device] === 1 ? 'opponent' : 'opponents'}`}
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
