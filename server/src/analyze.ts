import { createHash } from 'node:crypto';
import type {
  BuildInfo,
  EliminationBreakdown,
  EliminationCounts,
  EliminationVictimKind,
  FrequentOpponent,
  LobbyBreakdown,
  MatchDetail,
  MatchElimination,
  MatchEliminator,
  MatchPlayer,
  MatchSummary,
  MatchTeam,
  OpponentDeviceCounts,
  OpponentReport,
  OwnerSummary,
  PlaylistInfo,
  RawElimination,
  RawPlayer,
  RawReplayPayload,
} from './types.js';

export interface BuildMatchMeta {
  sourceFile: string;
  fileHash: string;
  now: string;
  /** Current upload/analysis version from versions.txt. */
  uploadVersion: number;
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Turns a raw playlist name into something readable.
 *
 * Fortnite does not publish a stable playlist dictionary inside the replay, so
 * this is a deliberately conservative label: recognised families get a clean
 * name, everything else keeps its own title-cased tokens.
 */
export function formatPlaylist(raw: string | null | undefined): PlaylistInfo {
  const value = (raw ?? '').trim();
  if (!value) {
    return { raw: null, label: 'Unknown mode', mode: 'Unknown mode', teamSize: null };
  }

  const body = value.replace(/^Playlist[_-]?/i, '');
  const lower = body.toLowerCase();

  let teamSize: string | null = null;
  if (/trios?/.test(lower)) teamSize = 'Trios';
  else if (/squads?/.test(lower)) teamSize = 'Squads';
  else if (/duos?/.test(lower)) teamSize = 'Duos';
  else if (/solo/.test(lower)) teamSize = 'Solo';

  let mode: string;
  if (/no.?build|zerobuild/.test(lower)) mode = 'Zero Build';
  else if (/showdown|arena/.test(lower)) mode = 'Arena';
  else if (/tournament|cup|championship/.test(lower)) mode = 'Tournament';
  else if (/default|battle.?royale|athena/.test(lower)) mode = 'Battle Royale';
  else {
    // Drop generic words and team-size tokens so e.g. "Playlist_Blitz_Solo"
    // becomes "Blitz · Solo" instead of guessing at a mode family.
    const cleaned = body
      .replace(/(squads?|duos?|trios?|solo)/gi, ' ')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    mode = cleaned ? titleCase(cleaned) : 'Unknown mode';
  }

  return { raw: value, label: teamSize ? `${mode} · ${teamSize}` : mode, mode, teamSize };
}

function titleCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(' ')
    .filter(Boolean)
    .map((word) => {
      // Keep all-caps abbreviations such as "BR" or "LTM" as-is.
      if (word.length <= 4 && /^[A-Z0-9]+$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function parseRelease(branch: string | null | undefined): string | null {
  if (!branch) return null;
  const match = /Release-(\d+(?:\.\d+)*)/i.exec(branch);
  return match ? match[1] : null;
}

function playerKey(player: RawPlayer, index: number): string {
  if (player.index !== null && player.index !== undefined) return `idx:${player.index}`;
  if (player.playerId) return `pid:${player.playerId}`;
  return `${player.isBot ? 'bot' : 'player'}:${index}`;
}

function playerName(player: RawPlayer): string {
  const name = player.name?.trim();
  if (name) return name;
  return player.isBot ? 'Unnamed bot' : 'Unknown player';
}

/** Stable real-player identity from the replay (epic/account id, then platform id). */
function realPlayerId(player: RawPlayer): string | null {
  for (const candidate of [player.playerId, player.epicId, player.platformUniqueNetId]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function participantKind(player: RawPlayer): EliminationVictimKind {
  if (!player.isBot) return 'real';
  return player.botId ? 'bot' : 'npc';
}

function normalizeIdentity(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

interface IdentityLookup {
  byIdentity: Map<string, RawPlayer>;
  ownerKeys: Set<string>;
}

function identityKeysOf(player: RawPlayer): Set<string> {
  const keys = new Set<string>();
  for (const key of [player.playerId, player.botId, player.name, player.customNameOverride]) {
    const normalized = normalizeIdentity(key);
    if (normalized) keys.add(normalized);
  }
  return keys;
}

function buildIdentityLookup(players: RawPlayer[], owner: RawPlayer | null): IdentityLookup {
  const byIdentity = new Map<string, RawPlayer>();
  // Prefer unique identifiers over display names when resolving a participant.
  for (const player of players) {
    for (const key of [player.playerId, player.botId]) {
      const normalized = normalizeIdentity(key);
      if (normalized && !byIdentity.has(normalized)) byIdentity.set(normalized, player);
    }
  }
  for (const player of players) {
    for (const key of [player.name, player.customNameOverride]) {
      const normalized = normalizeIdentity(key);
      if (normalized && !byIdentity.has(normalized)) byIdentity.set(normalized, player);
    }
  }

  return { byIdentity, ownerKeys: owner ? identityKeysOf(owner) : new Set<string>() };
}

function resolveParticipant(
  rawId: string | null | undefined,
  rawType: string | null | undefined,
  rawIsBot: boolean | null | undefined,
  mapped: RawPlayer | null,
): { name: string; kind: EliminationVictimKind } {
  if (mapped) {
    return { name: playerName(mapped), kind: participantKind(mapped) };
  }

  const id = rawId?.trim() ?? '';
  const type = rawType?.trim().toUpperCase() ?? '';
  const kind: EliminationVictimKind = rawIsBot || type === 'BOT' || type === 'NAMED_BOT' ? 'bot' : 'real';

  let name: string;
  if (type === 'NAMED_BOT' && id && id.toUpperCase() !== 'BOT') {
    name = id;
  } else if (kind === 'bot') {
    name = 'Unnamed bot';
  } else {
    name = 'Unknown player';
  }
  return { name, kind };
}

/**
 * Picks one player's eliminations out of the decoder's raw elimination events.
 * Knocks (knocked=true) are skipped, as are self-eliminations, and the victim
 * is resolved against the full raw player list so bots, NPCs and players
 * outside the tracked roster keep their proper names and classification.
 */
function resolvePlayerEliminations(
  rawEliminations: RawElimination[],
  lookup: IdentityLookup,
  player: RawPlayer | null,
): MatchElimination[] {
  if (!player) return [];
  const playerKeys = identityKeysOf(player);

  const resolved: MatchElimination[] = [];
  for (const elimination of rawEliminations) {
    if (elimination.knocked === true) continue;

    const eliminatorKey = normalizeIdentity(elimination.eliminatorId);
    if (!eliminatorKey || !playerKeys.has(eliminatorKey)) continue;

    const victimKey = normalizeIdentity(elimination.eliminatedId);
    if (victimKey && victimKey === eliminatorKey) continue;

    const mapped = victimKey ? (lookup.byIdentity.get(victimKey) ?? null) : null;
    if (mapped === player) continue;

    const { name: victimName, kind: victimKind } = resolveParticipant(
      elimination.eliminatedId,
      elimination.eliminatedType,
      elimination.eliminatedIsBot,
      mapped,
    );

    const rawTime = elimination.time?.trim();
    const elapsedMs =
      typeof elimination.elapsedMs === 'number' && Number.isFinite(elimination.elapsedMs)
        ? elimination.elapsedMs
        : null;

    resolved.push({
      time: rawTime ? rawTime : null,
      elapsedMs,
      victimName,
      victimKind,
    });
  }

  return resolved;
}

function countEliminations(eliminations: MatchElimination[]): EliminationCounts {
  const counts: EliminationCounts = { real: 0, bots: 0, npcs: 0 };
  for (const elimination of eliminations) {
    if (elimination.victimKind === 'real') counts.real += 1;
    else if (elimination.victimKind === 'bot') counts.bots += 1;
    else counts.npcs += 1;
  }
  return counts;
}

/**
 * Finds who eliminated the replay owner. Events are in playback order, so the
 * last finished (knocked=false) elimination with the owner as victim wins —
 * this covers players who were knocked, rebooted and eliminated again later.
 * Self-eliminations (storm, fall, disconnect) return null.
 */
function resolveOwnerEliminatedBy(
  rawEliminations: RawElimination[],
  lookup: IdentityLookup,
  owner: RawPlayer | null,
): MatchEliminator | null {
  if (!owner) return null;

  let result: MatchEliminator | null = null;
  for (const elimination of rawEliminations) {
    if (elimination.knocked === true) continue;

    const victimKey = normalizeIdentity(elimination.eliminatedId);
    if (!victimKey || !lookup.ownerKeys.has(victimKey)) continue;

    const eliminatorKey = normalizeIdentity(elimination.eliminatorId);
    if (!eliminatorKey || eliminatorKey === victimKey) continue;

    const mappedKiller = lookup.byIdentity.get(eliminatorKey) ?? null;
    if (mappedKiller === owner) continue;

    const { name, kind } = resolveParticipant(
      elimination.eliminatorId,
      elimination.eliminatorType,
      elimination.eliminatorIsBot,
      mappedKiller,
    );
    const rawTime = elimination.time?.trim();
    const platform = mappedKiller?.platform?.trim() || null;
    result = { name, kind, platform, time: rawTime ? rawTime : null };
  }

  return result;
}

const PC_PLATFORMS = new Set(['WIN', 'MAC', 'LNX']);
const CONSOLE_PLATFORMS = new Set(['PSN', 'PS3', 'PS4', 'PS5', 'XBL', 'X360', 'XSX', 'XBO', 'XBX']);
// Switch is grouped with mobile players for the compact device icon, matching the web UI.
const MOBILE_PLATFORMS = new Set(['SWT', 'AND', 'IOS', 'MOB', 'KRN']);

/** Maps replay platform codes to the compact device groups shown on match cards. */
export function deviceForPlatform(
  platform: string | null | undefined,
): keyof OpponentDeviceCounts | null {
  const key = platform?.trim().toUpperCase();
  if (!key) return null;
  if (CONSOLE_PLATFORMS.has(key)) return 'console';
  if (PC_PLATFORMS.has(key)) return 'pc';
  if (MOBILE_PLATFORMS.has(key)) return 'mobile';
  return null;
}

function compareNullableNumberAsc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function compareNullableNumberDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

/** Hard ceiling for participants in one Battle Royale lobby. */
export const MAX_LOBBY_PLAYERS = 100;

/**
 * Team indexes 1–2 are reserved (2 is the neutral NPC team) and the 100 lobby
 * teams are numbered 3–102. Higher indexes are overflow entities captured by
 * the replay, not slots in the lobby.
 */
const MAX_LOBBY_TEAM_INDEX = 102;

export type ParticipantKind = 'real' | 'bot' | 'npc' | 'overflow';

/**
 * Separates lobby participants from AI-controlled characters that are not bots.
 *
 * The replay's bIsABot flag (FortniteReplayReader's PlayerData.IsBot, emitted as
 * `isBot`) is true for both real AI bots and scripted NPCs such as guards,
 * henchmen, bosses and companions. Real bots carry a BotUniqueId (PlayerData
 * .BotId -> snapshot `botId`); NPCs have no BotUniqueId. Only AI entries with a
 * bot ID count as bots — NPCs are excluded from both sides of the lobby.
 */
export function classifyParticipant(player: RawPlayer): ParticipantKind {
  if (player.isBot && !player.botId) return 'npc';
  if (player.teamIndex != null && player.teamIndex > MAX_LOBBY_TEAM_INDEX) return 'overflow';
  return player.isBot ? 'bot' : 'real';
}

function compareMatchPlayers(a: MatchPlayer, b: MatchPlayer, ownerTeamIndex: number | null): number {
  if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
  if (!a.isBot) {
    if (a.isReplayOwner !== b.isReplayOwner) return a.isReplayOwner ? -1 : 1;
    const aIsTeammate = ownerTeamIndex !== null && a.teamIndex === ownerTeamIndex;
    const bIsTeammate = ownerTeamIndex !== null && b.teamIndex === ownerTeamIndex;
    if (aIsTeammate !== bIsTeammate) return aIsTeammate ? -1 : 1;
    return (
      compareNullableNumberAsc(a.placement, b.placement) ||
      compareNullableNumberDesc(a.kills, b.kills) ||
      a.name.localeCompare(b.name)
    );
  }
  return compareNullableNumberDesc(a.kills, b.kills) || a.name.localeCompare(b.name);
}

/**
 * Builds the stored match record from a decoder snapshot.
 * The important rule: never invent data. Missing values stay null.
 */
export function buildMatch(payload: RawReplayPayload, meta: BuildMatchMeta): MatchDetail {
  const replay = payload.replay;
  const players = Array.isArray(payload.players) ? payload.players : [];
  const teams = Array.isArray(payload.teams) ? payload.teams : [];

  const fingerprint = replay.gameSessionId?.trim()
    ? `session:${replay.gameSessionId.trim()}`
    : replay.guid?.trim()
      ? `guid:${replay.guid.trim()}`
      : `sha256:${meta.fileHash}`;

  const id = `m_${sha256Hex(fingerprint).slice(0, 12)}`;

  const classified = players.map((player) => ({ player, kind: classifyParticipant(player) }));
  const npcCount = classified.filter((entry) => entry.kind === 'npc').length;
  const teamOverflowCount = classified.filter((entry) => entry.kind === 'overflow').length;

  const ownerRaw = players.find((p) => p.isReplayOwner) ?? null;
  const teamMap = new Map<number, (typeof teams)[number]>();
  for (const team of teams) {
    if (team.teamIndex !== null && team.teamIndex !== undefined) teamMap.set(team.teamIndex, team);
  }

  const rawEliminations = Array.isArray(payload.eliminations) ? payload.eliminations : [];
  const identityLookup = buildIdentityLookup(players, ownerRaw);
  const ownerEliminations = resolvePlayerEliminations(rawEliminations, identityLookup, ownerRaw);
  const eliminatedBy = resolveOwnerEliminatedBy(rawEliminations, identityLookup, ownerRaw);
  const ownerTeamIndex = ownerRaw?.teamIndex ?? null;
  const teammateBreakdowns =
    ownerRaw && ownerTeamIndex !== null
      ? players
          .filter(
            (player) =>
              player !== ownerRaw &&
              !player.isReplayOwner &&
              !player.isBot &&
              player.teamIndex === ownerTeamIndex,
          )
          .map((player) => ({
            playerId: realPlayerId(player),
            name: playerName(player),
            ...countEliminations(resolvePlayerEliminations(rawEliminations, identityLookup, player)),
          }))
          .sort(
            (a, b) =>
              a.name.localeCompare(b.name) || (a.playerId ?? '').localeCompare(b.playerId ?? ''),
          )
      : [];
  const eliminationBreakdown: EliminationBreakdown = {
    owner: countEliminations(ownerEliminations),
    teammates: teammateBreakdowns,
  };

  const ownerTeam = ownerRaw?.teamIndex != null ? teamMap.get(ownerRaw.teamIndex) : undefined;
  const ownerPlacement = ownerRaw ? (ownerRaw.placement ?? ownerTeam?.placement ?? null) : null;

  const owner: OwnerSummary | null = ownerRaw
    ? {
        name: playerName(ownerRaw),
        teamIndex: ownerRaw.teamIndex ?? null,
        placement: ownerPlacement,
        kills: ownerRaw.kills ?? null,
        teamKills: ownerRaw.teamKills ?? null,
        platform: ownerRaw.platform ?? null,
        level: ownerRaw.level ?? null,
      }
    : null;

  const stats = payload.stats ?? null;
  const eliminations = stats ? stats.eliminations : (owner?.kills ?? null);
  const placement = owner?.placement ?? null;

  const build: BuildInfo = {
    branch: replay.branch ?? null,
    release: parseRelease(replay.branch),
    platform: replay.platform ?? null,
    ue4Version: replay.ue4Version ?? 0,
    ue5Version: replay.ue5Version ?? 0,
  };

  // NPCs and overflow entities are excluded; the remaining participants are
  // sorted and then hard-capped so a match never reports more than 100 players.
  const rankedPlayers: MatchPlayer[] = classified
    .filter((entry) => entry.kind === 'real' || entry.kind === 'bot')
    .map(({ player }, index) => ({
      id: playerKey(player, index),
      name: playerName(player),
      isBot: player.isBot,
      isReplayOwner: player.isReplayOwner,
      playerId: player.isBot ? null : realPlayerId(player),
      platform: player.platform ?? null,
      teamIndex: player.teamIndex ?? null,
      placement: player.placement ?? null,
      kills: player.kills ?? null,
      teamKills: player.teamKills ?? null,
      level: player.level ?? null,
      botId: player.botId ?? null,
      disconnected: player.disconnected === true,
    }));
  rankedPlayers.sort((a, b) => compareMatchPlayers(a, b, ownerTeamIndex));

  // Real players: the replay owner first, then teammates, then placement and
  // eliminations. Bots: most eliminations first, then alphabetically. When the
  // hard cap trims anyone, the replay owner, teammates and real players are
  // kept ahead of bots.
  const matchPlayers = rankedPlayers.slice(0, MAX_LOBBY_PLAYERS);
  const capOverflowCount = rankedPlayers.length - matchPlayers.length;

  const realPlayers = matchPlayers.filter((p) => !p.isBot);
  const bots = matchPlayers.filter((p) => p.isBot);
  const tracked = matchPlayers.length;

  const lobby: LobbyBreakdown = {
    tracked,
    realPlayers: realPlayers.length,
    bots: bots.length,
    botShare: tracked > 0 ? bots.length / tracked : 0,
    npcs: npcCount,
    overflow: teamOverflowCount + capOverflowCount,
    declaredMaxPlayers: replay.maxPlayers ?? null,
    declaredBots: replay.totalBots ?? null,
  };

  // Only tracked participants contribute to team counts and team rosters.
  const opponentDevices: OpponentDeviceCounts = { console: 0, pc: 0, mobile: 0 };
  for (const player of matchPlayers) {
    if (player.isBot || player.isReplayOwner) continue;
    if (ownerTeamIndex !== null && player.teamIndex === ownerTeamIndex) continue;
    const device = deviceForPlatform(player.platform);
    if (device) opponentDevices[device] += 1;
  }

  const teamCounts = new Map<number, { real: number; bots: number; names: string[] }>();
  for (const player of matchPlayers) {
    if (player.teamIndex == null) continue;
    const counts = teamCounts.get(player.teamIndex) ?? { real: 0, bots: 0, names: [] };
    if (player.isBot) counts.bots += 1;
    else counts.real += 1;
    counts.names.push(player.name);
    teamCounts.set(player.teamIndex, counts);
  }

  const matchTeams: MatchTeam[] = teams
    .filter((team) => team.teamIndex != null && teamCounts.has(team.teamIndex))
    .map((team) => {
      const counts = teamCounts.get(team.teamIndex as number)!;
      return {
        teamIndex: team.teamIndex ?? null,
        placement: team.placement ?? null,
        teamKills: team.teamKills ?? null,
        playerNames: counts.names,
        realPlayers: counts.real,
        bots: counts.bots,
      };
    })
    .sort(
      (a, b) =>
        compareNullableNumberAsc(a.placement, b.placement) || (a.teamIndex ?? 0) - (b.teamIndex ?? 0),
    );

  return {
    id,
    importedAt: meta.now,
    sourceFile: meta.sourceFile,
    fingerprint,
    uploadVersion: meta.uploadVersion,
    playedAt: replay.timestamp ?? replay.startedAtUtc ?? null,
    startedAtUtc: replay.startedAtUtc ?? null,
    durationMs: Math.max(0, replay.durationMs ?? 0),
    playlist: formatPlaylist(replay.playlist),
    build,
    map: replay.map?.trim() ? replay.map.trim() : null,
    lobby,
    result: {
      placement,
      eliminations,
      victory: placement === 1,
    },
    owner,
    eliminatedBy,
    eliminationBreakdown,
    opponentDevices,
    stats,
    players: matchPlayers,
    teams: matchTeams,
    eliminations: ownerEliminations,
    parserLibraryVersion: payload.parserLibraryVersion ?? 'unknown',
  };
}

export function toSummary(detail: MatchDetail): MatchSummary {
  const {
    players: _players,
    teams: _teams,
    eliminations: _eliminations,
    parserLibraryVersion: _version,
    ...summary
  } = detail;
  return summary;
}


/** One opponent appearance in one match, used by both the pure and SQLite aggregators. */
export interface OpponentEncounter {
  matchId: string;
  playedAt: string | null;
  importedAt: string;
  playerId: string;
  name: string;
}

/**
 * Aggregates pre-resolved opponent encounters into the frequent-opponents
 * report. Each encounter is already deduped per match and filtered to real,
 * non-teammate opponents by the caller.
 */
export function summarizeOpponentEncounters(
  encounters: OpponentEncounter[],
  analyzedMatches: number,
  legacyMatches: number,
): OpponentReport {
  interface Aggregate extends FrequentOpponent {
    lastTime: number;
  }

  const byPlayerId = new Map<string, Aggregate>();
  for (const encounter of encounters) {
    const playerId = encounter.playerId.trim();
    if (!playerId) continue;
    const lastSeen = encounter.playedAt ?? encounter.importedAt ?? null;
    const lastTime = timeValue(encounter);
    const existing = byPlayerId.get(playerId);
    if (!existing) {
      byPlayerId.set(playerId, {
        playerId,
        name: encounter.name,
        matches: 1,
        lastSeen,
        lastMatchId: encounter.matchId,
        lastTime,
      });
      continue;
    }

    existing.matches += 1;
    if (lastTime >= existing.lastTime) {
      existing.name = encounter.name;
      existing.lastSeen = lastSeen;
      existing.lastMatchId = encounter.matchId;
      existing.lastTime = lastTime;
    }
  }

  const opponents = [...byPlayerId.values()]
    .sort(
      (a, b) =>
        b.matches - a.matches ||
        b.lastTime - a.lastTime ||
        a.name.localeCompare(b.name) ||
        a.playerId.localeCompare(b.playerId),
    )
    .map(({ lastTime: _lastTime, ...opponent }) => opponent);

  return { opponents, analyzedMatches, legacyMatches };
}

/**
 * Aggregates the most frequent real-player opponents from full match details.
 * Opponents are keyed by their persistent player ID (never by display name),
 * counted once per match, and teammates of that match's replay owner are
 * excluded. Matches stored before player IDs were tracked are reported
 * separately instead of being guessed at from names.
 */
export function summarizeOpponents(details: MatchDetail[]): OpponentReport {
  const encounters: OpponentEncounter[] = [];
  let analyzedMatches = 0;
  let legacyMatches = 0;

  for (const match of details) {
    if (!match.owner) continue;

    const realNonOwners = match.players.filter((player) => !player.isBot && !player.isReplayOwner);
    const isLegacy = realNonOwners.some((player) => !('playerId' in player));
    if (isLegacy) {
      legacyMatches += 1;
      continue;
    }
    analyzedMatches += 1;

    const ownerTeam = match.owner.teamIndex;
    const seenInMatch = new Set<string>();
    for (const player of realNonOwners) {
      const playerId = player.playerId?.trim();
      if (!playerId || seenInMatch.has(playerId)) continue;
      if (ownerTeam !== null && player.teamIndex !== null && player.teamIndex === ownerTeam) continue;
      seenInMatch.add(playerId);
      encounters.push({
        matchId: match.id,
        playedAt: match.playedAt ?? null,
        importedAt: match.importedAt,
        playerId,
        name: player.name,
      });
    }
  }

  return summarizeOpponentEncounters(encounters, analyzedMatches, legacyMatches);
}

/** Newest first, by when the match was played; falls back to import time. */
export function sortSummaries<T extends MatchSummary>(matches: T[]): T[] {
  return [...matches].sort((a, b) => {
    const timeA = timeValue(a);
    const timeB = timeValue(b);
    if (timeB !== timeA) return timeB - timeA;
    return a.id.localeCompare(b.id);
  });
}

function timeValue(match: { playedAt: string | null; importedAt: string }): number {
  const played = match.playedAt ? Date.parse(match.playedAt) : Number.NaN;
  if (Number.isFinite(played)) return played;
  const imported = Date.parse(match.importedAt);
  return Number.isFinite(imported) ? imported : 0;
}
