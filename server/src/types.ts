/**
 * Snapshot emitted by the C# decoder (`parser/Program.cs`).
 * This is the raw contract between the decoder and the analysis layer.
 */
export interface RawStats {
  eliminations: number;
  accuracy: number;
  assists: number;
  weaponDamage: number;
  otherDamage: number;
  damageToPlayers: number;
  revives: number;
  damageTaken: number;
  damageToStructures: number;
  materialsGathered: number;
  materialsUsed: number;
  totalTraveled: number;
}

export interface RawPlayer {
  index: number | null;
  playerId: string | null;
  name: string | null;
  customNameOverride: string | null;
  streamerName: string | null;
  /** FortPlayerState.bIsABot (true for both real AI bots and scripted NPCs). */
  isBot: boolean;
  /** FortPlayerState.BotUniqueId; only real AI bots have one, NPCs have null. */
  botId: string | null;
  epicId: string | null;
  platformUniqueNetId: string | null;
  platform: string | null;
  teamIndex: number | null;
  placement: number | null;
  kills: number | null;
  teamKills: number | null;
  level: number | null;
  isReplayOwner: boolean;
  isPartyLeader: boolean;
  isUsingAnonymousMode: boolean | null;
  isUsingStreamerMode: boolean | null;
  disconnected: boolean | null;
  deathCause: number | null;
  deathTime: number | null;
  rebootCounter: number | null;
}

export interface RawTeam {
  teamIndex: number | null;
  placement: number | null;
  teamKills: number | null;
  partyOwnerId: number | null;
  playerIds: (number | null)[];
  playerNames: (string | null)[];
}

export interface RawReplayInfo {
  friendlyName: string | null;
  timestamp: string | null;
  durationMs: number;
  isEncrypted: boolean;
  isCompressed: boolean;
  isLive: boolean;
  guid: string | null;
  branch: string | null;
  platform: string | null;
  ue4Version: number;
  ue5Version: number;
  engineNetworkVersion: number;
  gameSessionId: string | null;
  startedAtUtc: string | null;
  matchEndTime: number | null;
  playlist: string | null;
  map: string | null;
  maxPlayers: number | null;
  teamSize: number | null;
  totalTeams: number | null;
  totalBots: number | null;
  winningTeam: number | null;
  recorderId: number | null;
}

export interface RawElimination {
  /** Formatted time within the replay, e.g. "01:41". */
  time: string | null;
  /** Event start time in milliseconds from the replay start, when available. */
  elapsedMs: number | null;
  gunType: number | null;
  /** True for a knockdown event; false for the elimination itself. */
  knocked: boolean;
  eliminatorId: string | null;
  eliminatorType: string | null;
  eliminatorIsBot: boolean;
  eliminatedId: string | null;
  eliminatedType: string | null;
  eliminatedIsBot: boolean;
}

export interface RawReplayPayload {
  schemaVersion: number;
  parserLibraryVersion: string;
  replay: RawReplayInfo;
  stats: RawStats | null;
  players: RawPlayer[];
  teams: RawTeam[];
  eliminations?: RawElimination[];
}

/** How a playlist name is presented in the UI. */
export interface PlaylistInfo {
  raw: string | null;
  /** e.g. "Zero Build · Squads" */
  label: string;
  /** e.g. "Zero Build" */
  mode: string;
  /** e.g. "Squads" or null when the playlist has no team size. */
  teamSize: string | null;
}

/** The headline feature: who was actually in the lobby? */
export interface LobbyBreakdown {
  /** Participants counted in the lobby (real players + bots), never more than 100. */
  tracked: number;
  realPlayers: number;
  /** AI-controlled players with a bot ID (excludes NPCs and other special AI). */
  bots: number;
  /** Fraction (0..1) of tracked participants that are bots. */
  botShare: number;
  /** AI-controlled entries without a bot ID (guards, henchmen, bosses, companions). */
  npcs: number;
  /** Non-NPC entries left out by the valid team range or the 100-player cap. */
  overflow: number;
  /** MaxPlayers declared by the game state, when present. */
  declaredMaxPlayers: number | null;
  /** TotalBots declared by the game state, when present. */
  declaredBots: number | null;
}

export interface OwnerSummary {
  name: string;
  teamIndex: number | null;
  placement: number | null;
  kills: number | null;
  teamKills: number | null;
  platform: string | null;
  level: number | null;
}

export interface MatchResult {
  placement: number | null;
  eliminations: number | null;
  victory: boolean;
}

export interface BuildInfo {
  branch: string | null;
  /** Short release parsed from the branch, e.g. "32.00". */
  release: string | null;
  platform: string | null;
  ue4Version: number;
  ue5Version: number;
}

export interface MatchSummary {
  id: string;
  importedAt: string;
  sourceFile: string;
  fingerprint: string;
  /** Upload/analysis feature version this record was decoded against (versions.txt). */
  uploadVersion: number;
  /** Timestamp reported by the replay (local recording time, no offset). */
  playedAt: string | null;
  startedAtUtc: string | null;
  durationMs: number;
  playlist: PlaylistInfo;
  build: BuildInfo;
  map: string | null;
  lobby: LobbyBreakdown;
  result: MatchResult;
  owner: OwnerSummary | null;
  /** Who eliminated the replay owner in their final death; null when no player killer was recorded. */
  eliminatedBy: MatchEliminator | null;
  /** Owner + teammate eliminations split by victim kind (real/bot/NPC). */
  eliminationBreakdown?: EliminationBreakdown;
  /** Tracked real opponents (owner and teammates excluded) counted by device group. */
  opponentDevices?: OpponentDeviceCounts;
  /** Favorites found in this match's tracked roster (computed from the favorites table). */
  favoritePlayers?: FavoritePlayerRef[];
  stats: RawStats | null;
}

export interface MatchPlayer {
  /** Stable only within one match. */
  id: string;
  name: string;
  isBot: boolean;
  isReplayOwner: boolean;
  /** Persistent real-player/account ID from the replay; null for AI entries or when unavailable. */
  playerId: string | null;
  platform: string | null;
  teamIndex: number | null;
  placement: number | null;
  kills: number | null;
  teamKills: number | null;
  level: number | null;
  botId: string | null;
  disconnected: boolean;
}

export interface MatchTeam {
  teamIndex: number | null;
  placement: number | null;
  teamKills: number | null;
  playerNames: string[];
  realPlayers: number;
  bots: number;
}

export type EliminationVictimKind = 'real' | 'bot' | 'npc';

export interface MatchElimination {
  /** Formatted time within the replay, e.g. "01:41". */
  time: string | null;
  elapsedMs: number | null;
  victimName: string;
  /** Uses the same real/bot/NPC classification as the lobby breakdown. */
  victimKind: EliminationVictimKind;
}

export interface MatchEliminator {
  name: string;
  /** Uses the same real/bot/NPC classification as the lobby breakdown. */
  kind: EliminationVictimKind;
  /** Platform code reported for the killer (e.g. WIN, PS5, XSX, SWT, IOS), when known. */
  platform: string | null;
  /** Formatted event time of the elimination, e.g. "16:25". */
  time: string | null;
}

export interface EliminationCounts {
  real: number;
  bots: number;
  npcs: number;
}

export interface TeammateEliminationCounts extends EliminationCounts {
  playerId: string | null;
  name: string;
}

export interface EliminationBreakdown {
  owner: EliminationCounts;
  teammates: TeammateEliminationCounts[];
}

export interface OpponentDeviceCounts {
  console: number;
  pc: number;
  mobile: number;
}

export interface MatchDetail extends MatchSummary {
  players: MatchPlayer[];
  teams: MatchTeam[];
  /** Players the replay owner eliminated (knocks excluded), in event order. */
  eliminations: MatchElimination[];
  parserLibraryVersion: string;
}

export interface ImportResult {
  match: MatchSummary;
  duplicate: boolean;
  /** True when an existing stale-version record was re-decoded and replaced. */
  reparsed?: boolean;
}

/** A user-managed player ID worth flagging when they appear in a match. */
export interface FavoritePlayerRef {
  playerId: string;
  name: string;
}

export interface FavoritePlayer extends FavoritePlayerRef {
  createdAt: string;
  /** Number of stored matches where this player ID appears in the tracked roster. */
  matches: number;
  lastSeen: string | null;
  lastMatchId: string | null;
}

/** A real player repeatedly found on the opposing side across matches. */
export interface FrequentOpponent {
  /** Persistent player/account ID from the replay, used for aggregation. */
  playerId: string;
  /** Most recently seen display name for this player ID. */
  name: string;
  /** Number of matches where this player was an opponent (one count per match). */
  matches: number;
  /** Date of the most recent encounter (played time, falling back to import time). */
  lastSeen: string | null;
  /** Match id of the most recent encounter. */
  lastMatchId: string;
}

export interface OpponentReport {
  opponents: FrequentOpponent[];
  /** Matches with player-ID data that were included in the aggregation. */
  analyzedMatches: number;
  /** Matches skipped because they were stored before player IDs were recorded. */
  legacyMatches: number;
}
