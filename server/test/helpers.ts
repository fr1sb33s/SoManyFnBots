import type { RawElimination, RawPlayer, RawReplayPayload } from '../src/types.js';

export function makePlayer(overrides: Partial<RawPlayer> = {}): RawPlayer {
  return {
    index: 1,
    playerId: 'EPIC-1',
    name: 'Player One',
    customNameOverride: null,
    streamerName: null,
    isBot: false,
    botId: null,
    epicId: 'EPIC-1',
    platformUniqueNetId: null,
    platform: 'WIN',
    teamIndex: 1,
    placement: 1,
    kills: 2,
    teamKills: 2,
    level: 25,
    isReplayOwner: false,
    isPartyLeader: false,
    isUsingAnonymousMode: null,
    isUsingStreamerMode: null,
    disconnected: null,
    deathCause: null,
    deathTime: null,
    rebootCounter: null,
    ...overrides,
  };
}

export function makeElimination(overrides: Partial<RawElimination> = {}): RawElimination {
  return {
    time: '01:30',
    elapsedMs: 90_000,
    gunType: 3,
    knocked: false,
    eliminatorId: 'OWNER',
    eliminatorType: 'PLAYER',
    eliminatorIsBot: false,
    eliminatedId: 'RIVAL',
    eliminatedType: 'PLAYER',
    eliminatedIsBot: false,
    ...overrides,
  };
}

export function makeRawPayload(overrides: Partial<RawReplayPayload> = {}): RawReplayPayload {
  const replay = {
    friendlyName: 'Test Replay',
    timestamp: '2026-01-15T20:30:00.000',
    durationMs: 900_000,
    isEncrypted: true,
    isCompressed: true,
    isLive: false,
    guid: 'GUID-1',
    branch: '++Fortnite+Release-32.00',
    platform: 'WindowsClient',
    ue4Version: 522,
    ue5Version: 1013,
    engineNetworkVersion: 36,
    gameSessionId: 'session-1',
    startedAtUtc: '2026-01-15T20:30:05.000',
    matchEndTime: 900.5,
    playlist: 'Playlist_Habanero_NoBuild_PunchBerry_Squads',
    map: null,
    maxPlayers: 40,
    teamSize: 4,
    totalTeams: 10,
    totalBots: null,
    winningTeam: 3,
    recorderId: 10,
    ...(overrides.replay ?? {}),
  };

  return {
    schemaVersion: 2,
    parserLibraryVersion: '3.2.1',
    replay,
    stats:
      overrides.stats !== undefined
        ? overrides.stats
        : {
            eliminations: 5,
            accuracy: 0.5,
            assists: 2,
            weaponDamage: 1200,
            otherDamage: 100,
            damageToPlayers: 1300,
            revives: 1,
            damageTaken: 800,
            damageToStructures: 500,
            materialsGathered: 300,
            materialsUsed: 150,
            totalTraveled: 250_000,
          },
    players: overrides.players ?? [
      makePlayer({ index: 10, playerId: 'OWNER', epicId: 'OWNER', name: 'Recorder', isReplayOwner: true, teamIndex: 3, placement: 1, kills: 5, teamKills: 7 }),
      makePlayer({ index: 11, playerId: 'MATE', epicId: 'MATE', name: 'Teammate', teamIndex: 3, placement: 1, kills: 2 }),
      makePlayer({ index: 20, playerId: 'RIVAL', epicId: 'RIVAL', name: 'Rival', teamIndex: 7, placement: 2, kills: 1 }),
      makePlayer({ index: 30, playerId: 'bot-1', epicId: null, name: 'Bot Alpha', isBot: true, botId: 'bot-1', teamIndex: 4, placement: null, kills: 1 }),
      makePlayer({ index: 31, playerId: 'bot-2', epicId: null, name: 'Bot Beta', isBot: true, botId: 'bot-2', teamIndex: 5, placement: null, kills: null }),
    ],
    teams: overrides.teams ?? [
      { teamIndex: 3, placement: 1, teamKills: 7, partyOwnerId: 10, playerIds: [10, 11], playerNames: ['Recorder', 'Teammate'] },
      { teamIndex: 4, placement: null, teamKills: 1, partyOwnerId: null, playerIds: [30], playerNames: ['Bot Alpha'] },
    ],
    eliminations: overrides.eliminations ?? [],
  };
}
