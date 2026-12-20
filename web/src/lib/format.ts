const numberFormatter = new Intl.NumberFormat('en-US');

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return numberFormatter.format(value);
}

/** Formats a 0..1 fraction as a percent string. */
export function formatPercent(fraction: number, digits = 0): string {
  if (!Number.isFinite(fraction)) return '—';
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function formatAccuracy(accuracy: number | null | undefined): string {
  if (accuracy === null || accuracy === undefined || !Number.isFinite(accuracy)) return '—';
  const pct = accuracy * 100;
  return pct === 0 ? '0%' : `${pct.toFixed(1)}%`;
}

/** 1,325,156 ms -> "22:05"; one hour or more -> "1:02:10". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

/** 7,200,000 ms -> "2h 0m"; 600,000 -> "10m". */
export function formatTotalTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m';
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes}m`;
}

/** Replay timestamps have no timezone offset; they are shown as recorded. */
function parseReplayDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatPlayedAt(value: string | null | undefined): string {
  if (!value) return 'Unknown date';
  const date = parseReplayDate(value);
  if (!date) return value;

  const now = new Date();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  if (dayDiff === 0) return `Today · ${time}`;
  if (dayDiff === 1) return `Yesterday · ${time}`;

  const dateText = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${dateText} · ${time}`;
}

/** Same as formatPlayedAt but without the clock time, e.g. "Yesterday" or "Dec 19". */
export function formatSeenDate(value: string | null | undefined): string {
  return formatPlayedAt(value).split(' · ')[0] ?? 'Unknown date';
}

export function formatFullDate(value: string | null | undefined): string {
  if (!value) return 'Date unknown';
  const date = parseReplayDate(value);
  if (!date) return value;
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Distance in Unreal units (cm). */
export function formatDistance(centimeters: number | null | undefined): string {
  if (centimeters === null || centimeters === undefined || !Number.isFinite(centimeters)) return '—';
  const meters = centimeters / 100;
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

const PLATFORM_LABELS: Record<string, string> = {
  WIN: 'PC',
  MAC: 'Mac',
  LNX: 'Linux',
  PSN: 'PlayStation',
  PS4: 'PlayStation',
  PS5: 'PlayStation',
  XBL: 'Xbox',
  XSX: 'Xbox',
  SWT: 'Switch',
  AND: 'Android',
  IOS: 'iOS',
  KRN: 'Korea',
};

export function platformLabel(platform: string | null | undefined): string | null {
  if (!platform) return null;
  const key = platform.trim().toUpperCase();
  if (!key) return null;
  return PLATFORM_LABELS[key] ?? platform.trim();
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const chars = words.slice(0, 2).map((word) => Array.from(word)[0] ?? '');
  return chars.join('').toUpperCase() || '?';
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatCount(count)} ${count === 1 ? singular : plural}`;
}
