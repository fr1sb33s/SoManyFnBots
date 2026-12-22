import { Gamepad2, Monitor, Smartphone } from 'lucide-react';
import { deviceForPlatform, deviceLabel, platformLabel, type GameDevice } from '../lib/format';

const DEVICE_ICONS = {
  pc: Monitor,
  console: Gamepad2,
  mobile: Smartphone,
} as const;

/** The bare lucide icon for a device group, shared by player and opponent-device displays. */
export function DeviceGlyph({ device, size = 12 }: { device: GameDevice; size?: number }) {
  const Icon = DEVICE_ICONS[device];
  return <Icon size={size} aria-hidden="true" />;
}

/** Small device icon for a player's replay platform: PC, console, or mobile (incl. Switch). */
export function DeviceIcon({ platform }: { platform?: string | null }) {
  const device = deviceForPlatform(platform);
  if (!device) return null;
  const deviceText = deviceLabel(device);
  const platformText = platformLabel(platform);
  const description =
    platformText && platformText !== deviceText
      ? `Played on ${platformText} (${deviceText})`
      : `Played on ${deviceText}`;
  return (
    <span
      className={`device-icon device-icon--${device}`}
      role="img"
      aria-label={description}
      title={description}
    >
      <DeviceGlyph device={device} size={12} />
    </span>
  );
}
