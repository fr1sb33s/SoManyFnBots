const PROFILE_SEARCH_BASE = 'https://fortnitetracker.com/profile/search';

/**
 * Builds a FortniteTracker profile search URL for a player name.
 * Spaces become "+" (e.g. Agent Virtue -> ?q=Agent+Virtue) via URLSearchParams.
 */
export function fortniteTrackerProfileUrl(name: string): string {
  const query = new URLSearchParams({ q: name.trim() }).toString();
  return `${PROFILE_SEARCH_BASE}?${query}`;
}
