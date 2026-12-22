import { Gamepad2, Monitor, Smartphone } from 'lucide-react';
import { deviceForPlatform, deviceLabel, platformLabel } from '../lib/format';

/** Small device icon for a player's replay platform: PC, console, or mobile (incl. Switch). */
export function DeviceIcon({ platform }: { platform?: string | null }) {
  const device = deviceForPlatform(platform);
  if (!device) return null;
  const Icon = device === 'pc' ? Monitor : device === 'console' ? Gamepad2 : Smartphone;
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
      <Icon size={12} aria-hidden="true" />
    </span>
  );
}
