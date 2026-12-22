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

export interface PlaylistInfo {
  raw: string | null;
  label: string;
  mode: string;
  teamSize: string | null;
}

export interface LobbyBreakdown {
  /** Real players plus bots, capped at 100. */
  tracked: number;
  realPlayers: number;
  /** Only AI-controlled players that carry a bot ID. */
  bots: number;
  botShare: number;
  /** AI-controlled NPCs / special characters without a bot ID (not counted). */
  npcs: number;
  /** Entries left out by the valid-team range or 100-player cap (not counted). */
  overflow: number;
  declaredMaxPlayers: number | null;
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
  uploadVersion?: number;
  playedAt: string | null;
  startedAtUtc: string | null;
  durationMs: number;
  playlist: PlaylistInfo;
  build: BuildInfo;
  map: string | null;
  lobby: LobbyBreakdown;
  result: MatchResult;
  owner: OwnerSummary | null;
  /** Missing on matches imported before eliminator tracking. */
  eliminatedBy?: MatchEliminator | null;
  /** Owner + teammate eliminations split by victim kind (real/bot/NPC). */
  eliminationBreakdown?: EliminationBreakdown;
  /** Tracked real opponents (owner and teammates excluded) by device group. */
  opponentDevices?: OpponentDeviceCounts;
  favoritePlayers?: FavoritePlayerRef[];
  stats: RawStats | null;
}

export interface MatchPlayer {
  id: string;
  name: string;
  isBot: boolean;
  isReplayOwner: boolean;
  /** Persistent real-player/account ID; absent on matches imported before this was stored. */
  playerId?: string | null;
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
  time: string | null;
  elapsedMs: number | null;
  victimName: string;
  victimKind: EliminationVictimKind;
}

export interface MatchEliminator {
  name: string;
  kind: EliminationVictimKind;
  /** Missing on matches imported before killer platform tracking. */
  platform?: string | null;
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
  /** Missing on matches imported before eliminations were recorded. */
  eliminations?: MatchElimination[];
  parserLibraryVersion: string;
}

export interface ImportResult {
  match: MatchSummary;
  duplicate: boolean;
  reparsed?: boolean;
}

export interface FavoritePlayerRef {
  playerId: string;
  name: string;
}

export interface FavoritePlayer extends FavoritePlayerRef {
  createdAt: string;
  matches: number;
  lastSeen: string | null;
  lastMatchId: string | null;
}

export interface FrequentOpponent {
  playerId: string;
  name: string;
  matches: number;
  lastSeen: string | null;
  lastMatchId: string;
}

export interface OpponentReport {
  opponents: FrequentOpponent[];
  analyzedMatches: number;
  legacyMatches: number;
}
