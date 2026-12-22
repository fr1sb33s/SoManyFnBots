import { describe, expect, it } from 'vitest';
import {
  MAX_LOBBY_PLAYERS,
  buildMatch,
  classifyParticipant,
  deviceForPlatform,
  formatPlaylist,
  parseRelease,
  sortSummaries,
  summarizeOpponents,
  toSummary,
} from '../src/analyze.js';
import type { RawPlayer } from '../src/types.js';
import { makeElimination, makePlayer, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'match.replay', fileHash: 'abc123', now: '2026-01-16T10:00:00.000Z', uploadVersion: 3 };

describe('formatPlaylist', () => {
  it('recognises Zero Build squads and drops seasonal flavour tokens', () => {
    const info = formatPlaylist('Playlist_Habanero_NoBuild_PunchBerry_Squads');
    expect(info).toMatchObject({ mode: 'Zero Build', teamSize: 'Squads', label: 'Zero Build · Squads' });
    expect(info.raw).toBe('Playlist_Habanero_NoBuild_PunchBerry_Squads');
  });

  it('handles classic default playlists', () => {
    expect(formatPlaylist('Playlist_DefaultDuo').label).toBe('Battle Royale · Duos');
    expect(formatPlaylist('Playlist_DefaultSquad').label).toBe('Battle Royale · Squads');
  });

  it('handles arena and solo playlists', () => {
    expect(formatPlaylist('Playlist_ShowdownAlt_Duos').label).toBe('Arena · Duos');
    expect(formatPlaylist('Playlist_NoBuildBR_Solo').label).toBe('Zero Build · Solo');
    expect(formatPlaylist('Playlist_Tournament_Trios').label).toBe('Tournament · Trios');
  });

  it('falls back to title-cased tokens for unknown families', () => {
    expect(formatPlaylist('Playlist_Blitz_Solo').label).toBe('Blitz · Solo');
    expect(formatPlaylist('Playlist_WildWest_Duos').label).toBe('Wild West · Duos');
  });

  it('handles missing playlist names', () => {
    expect(formatPlaylist(null)).toMatchObject({ raw: null, label: 'Unknown mode', mode: 'Unknown mode' });
    expect(formatPlaylist('')).toMatchObject({ raw: null, label: 'Unknown mode' });
  });
});

describe('parseRelease', () => {
  it('pulls the release from the branch string', () => {
    expect(parseRelease('++Fortnite+Release-32.00')).toBe('32.00');
    expect(parseRelease('++Fortnite+Release-11.11-CL-123')).toBe('11.11');
    expect(parseRelease('unknown')).toBeNull();
    expect(parseRelease(null)).toBeNull();
  });
});

describe('buildMatch', () => {
  it('splits the lobby into real players and bots', () => {
    const match = buildMatch(makeRawPayload(), meta);

    expect(match.lobby).toMatchObject({
      tracked: 5,
      realPlayers: 3,
      bots: 2,
      npcs: 0,
      overflow: 0,
      botShare: 0.4,
      declaredMaxPlayers: 40,
    });
    expect(match.lobby.bots + match.lobby.realPlayers).toBe(match.lobby.tracked);
    expect(match.players.find((p) => p.name === 'Rival')).toMatchObject({ playerId: 'RIVAL' });
    expect(match.players.find((p) => p.name === 'Bot Alpha')).toMatchObject({ playerId: null });
  });

  it('derives the headline result from the replay owner and stats event', () => {
    const match = buildMatch(makeRawPayload(), meta);

    expect(match.owner).toMatchObject({ name: 'Recorder', placement: 1, teamIndex: 3, kills: 5 });
    expect(match.result).toEqual({ placement: 1, eliminations: 5, victory: true });
    expect(match.playlist.label).toBe('Zero Build · Squads');
    expect(match.uploadVersion).toBe(3);
    expect(match.build.release).toBe('32.00');
    expect(match.playedAt).toBe('2026-01-15T20:30:00.000');
    expect(match.sourceFile).toBe('match.replay');
  });

  it('falls back to the recorder id when the owner flag is missing', () => {
    expect(buildMatch(makeRawPayload(), meta).owner?.name).toBe('Recorder');
  });

  it('handles lobbies with no bots', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, name: 'Solo', isReplayOwner: true, kills: 0, placement: 12 }),
        makePlayer({ index: 2, name: 'Other' }),
      ],
    });
    const match = buildMatch(payload, meta);
    expect(match.lobby).toMatchObject({ tracked: 2, realPlayers: 2, bots: 0, botShare: 0 });
  });

  it('handles a match with no players or stats without throwing', () => {
    const payload = makeRawPayload({ players: [], teams: [], stats: null });
    const match = buildMatch(payload, meta);
    expect(match.lobby).toMatchObject({ tracked: 0, realPlayers: 0, bots: 0, botShare: 0 });
    expect(match.owner).toBeNull();
    expect(match.result).toEqual({ placement: null, eliminations: null, victory: false });
  });

  it('uses the team placement when the owner has none', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 10, name: 'Owner', isReplayOwner: true, teamIndex: 3, placement: null, kills: 1 }),
      ],
      teams: [{ teamIndex: 3, placement: 4, teamKills: 1, partyOwnerId: 10, playerIds: [10], playerNames: ['Owner'] }],
      stats: null,
    });
    const match = buildMatch(payload, meta);
    expect(match.owner?.placement).toBe(4);
    expect(match.result).toMatchObject({ placement: 4, eliminations: 1, victory: false });
  });

  it('dedupes by game session first, then guid, then file hash', () => {
    const bySession = buildMatch(makeRawPayload(), meta);
    const sameAgain = buildMatch(makeRawPayload({ replay: { ...makeRawPayload().replay, guid: 'OTHER' } }), meta);
    expect(sameAgain.id).toBe(bySession.id);
    expect(bySession.fingerprint).toBe('session:session-1');

    const byGuid = buildMatch(makeRawPayload({ replay: { ...makeRawPayload().replay, gameSessionId: null } }), meta);
    expect(byGuid.fingerprint).toBe('guid:GUID-1');

    const byHash = buildMatch(
      makeRawPayload({ replay: { ...makeRawPayload().replay, gameSessionId: null, guid: null } }),
      { ...meta, fileHash: 'deadbeef' },
    );
    expect(byHash.fingerprint).toBe('sha256:deadbeef');
  });

  it('sorts real players with the owner first, then by placement; bots by eliminations', () => {
    const match = buildMatch(makeRawPayload(), meta);
    expect(match.players.map((p) => p.name)).toEqual(['Recorder', 'Teammate', 'Rival', 'Bot Alpha', 'Bot Beta']);
    expect(match.players[0].isReplayOwner).toBe(true);
  });

  it('sorts real players with the owner first, then teammates, then other real players', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, playerId: 'OWNER', epicId: 'OWNER', name: 'Owner', isReplayOwner: true, teamIndex: 3, placement: 5 }),
        makePlayer({ index: 2, playerId: 'RIVAL', epicId: 'RIVAL', name: 'Rival', teamIndex: 7, placement: 1 }),
        makePlayer({ index: 3, playerId: 'MATE', epicId: 'MATE', name: 'Mate', teamIndex: 3, placement: 5 }),
        makePlayer({ index: 4, playerId: 'MATE2', epicId: 'MATE2', name: 'Mate Two', teamIndex: 3, placement: 5 }),
      ],
    });
    const match = buildMatch(payload, meta);
    expect(match.players.map((p) => p.name)).toEqual(['Owner', 'Mate', 'Mate Two', 'Rival']);
  });

  it('gives every player a stable key and a readable fallback name', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: null, playerId: null, epicId: null, name: null, isReplayOwner: false }),
        makePlayer({ index: 99, name: null, isBot: true, botId: 'bot-x', platform: null, kills: null, teamIndex: null }),
      ],
    });
    const match = buildMatch(payload, meta);
    expect(match.players[0]).toMatchObject({ name: 'Unknown player', id: 'player:0' });
    expect(match.players[1]).toMatchObject({ name: 'Unnamed bot', id: 'idx:99', isBot: true });
    expect(match.players[1].kills).toBeNull();
  });

  it('counts real players and bots per team', () => {
    const match = buildMatch(makeRawPayload(), meta);
    expect(match.teams[0]).toMatchObject({ teamIndex: 3, realPlayers: 2, bots: 0 });
    expect(match.teams[1]).toMatchObject({ teamIndex: 4, realPlayers: 0, bots: 1 });
  });

  it('toSummary strips the roster while keeping the lobby breakdown', () => {
    const match = buildMatch(makeRawPayload(), meta);
    const summary = toSummary(match);
    expect(summary).not.toHaveProperty('players');
    expect(summary).not.toHaveProperty('teams');
    expect(summary).not.toHaveProperty('eliminations');
    expect(summary.eliminatedBy).toBeNull();
    expect(summary.lobby.bots).toBe(2);
  });
});

describe('bot, NPC and lobby-cap filtering', () => {
  const npc = (overrides: Partial<RawPlayer> = {}): RawPlayer =>
    makePlayer({
      playerId: null,
      epicId: null,
      platform: null,
      platformUniqueNetId: null,
      name: 'Guard',
      customNameOverride: 'Guard',
      isBot: true,
      botId: null,
      teamIndex: 2,
      placement: null,
      kills: null,
      teamKills: null,
      ...overrides,
    });

  const bot = (overrides: Partial<RawPlayer> = {}): RawPlayer =>
    makePlayer({
      name: 'Bot One',
      isBot: true,
      botId: 'bot-1',
      playerId: 'bot-1',
      epicId: 'bot-1',
      platform: null,
      teamIndex: 4,
      placement: null,
      ...overrides,
    });

  it('uses IsBot plus a bot ID for bots and treats AI entries without one as NPCs', () => {
    expect(classifyParticipant(makePlayer({ isBot: false, botId: null }))).toBe('real');
    expect(classifyParticipant(bot({ teamIndex: 102 }))).toBe('bot');
    expect(classifyParticipant(npc())).toBe('npc');
    expect(classifyParticipant(npc({ teamIndex: 16 }))).toBe('npc');
    expect(classifyParticipant(makePlayer({ isBot: false, teamIndex: 103 }))).toBe('overflow');
  });

  it('excludes NPCs from bots, real players, roster and teams', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, name: 'Recorder', isReplayOwner: true, teamIndex: 3, placement: 1 }),
        makePlayer({ index: 2, name: 'Teammate', teamIndex: 3, placement: 1 }),
        bot({ index: 3, teamIndex: 4 }),
        npc({ index: 4, name: 'Guard', customNameOverride: 'Guard', teamIndex: 2 }),
        npc({ index: 5, name: 'Boss', customNameOverride: 'Boss', teamIndex: 16 }),
      ],
      teams: [
        { teamIndex: 2, placement: null, teamKills: null, partyOwnerId: null, playerIds: [4, 5], playerNames: ['Guard', 'Boss'] },
        { teamIndex: 3, placement: 1, teamKills: 7, partyOwnerId: 1, playerIds: [1, 2], playerNames: ['Recorder', 'Teammate'] },
        { teamIndex: 4, placement: null, teamKills: 1, partyOwnerId: null, playerIds: [3], playerNames: ['Bot One'] },
        { teamIndex: 16, placement: null, teamKills: 1, partyOwnerId: 5, playerIds: [5], playerNames: ['Boss'] },
      ],
    });
    const match = buildMatch(payload, meta);

    expect(match.lobby).toMatchObject({
      tracked: 3,
      realPlayers: 2,
      bots: 1,
      npcs: 2,
      overflow: 0,
    });
    expect(match.lobby.botShare).toBeCloseTo(1 / 3);
    expect(match.lobby.tracked + match.lobby.npcs + match.lobby.overflow).toBe(5);
    expect(match.players.map((p) => p.name)).toEqual(['Recorder', 'Teammate', 'Bot One']);
    expect(match.teams.map((team) => team.teamIndex)).toEqual([3, 4]);
    expect(match.teams.find((team) => team.teamIndex === 4)).toMatchObject({
      realPlayers: 0,
      bots: 1,
      playerNames: ['Bot One'],
    });
  });

  it('removes NPCs from a shared team while keeping its tracked player', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, name: 'Solo', isReplayOwner: true, teamIndex: 16, placement: 1 }),
        npc({ index: 2, name: 'Rosie', customNameOverride: 'Rosie', teamIndex: 16 }),
      ],
      teams: [
        { teamIndex: 16, placement: 1, teamKills: 1, partyOwnerId: 1, playerIds: [1, 2], playerNames: ['Solo', 'Rosie'] },
        { teamIndex: 2, placement: null, teamKills: null, partyOwnerId: null, playerIds: [], playerNames: [] },
      ],
    });
    const match = buildMatch(payload, meta);

    expect(match.lobby).toMatchObject({ tracked: 1, realPlayers: 1, bots: 0, npcs: 1, overflow: 0 });
    expect(match.players.map((p) => p.name)).toEqual(['Solo']);
    expect(match.teams).toEqual([
      {
        teamIndex: 16,
        placement: 1,
        teamKills: 1,
        playerNames: ['Solo'],
        realPlayers: 1,
        bots: 0,
      },
    ]);
  });

  it('excludes overflow teams above index 102 but keeps valid high-index teams', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, name: 'Owner', isReplayOwner: true, teamIndex: 3, placement: 1 }),
        bot({ index: 2, name: 'TimeSplat', botId: 'bot-100', playerId: 'bot-100', teamIndex: 100, placement: 92 }),
        makePlayer({ index: 3, name: 'Overflow One', teamIndex: 103, placement: null }),
        makePlayer({ index: 4, name: 'Overflow Two', teamIndex: 105, placement: 7 }),
        npc({ index: 5, name: 'Rosie', customNameOverride: 'Rosie', teamIndex: 104 }),
      ],
    });
    const match = buildMatch(payload, meta);

    expect(match.lobby).toMatchObject({
      tracked: 2,
      realPlayers: 1,
      bots: 1,
      npcs: 1,
      overflow: 2,
    });
    expect(match.players.map((p) => p.name)).toEqual(['Owner', 'TimeSplat']);
  });

  it('never tracks more than 100 participants and reports trimmed entries as overflow', () => {
    const humans = Array.from({ length: 70 }, (_, i) =>
      makePlayer({
        index: 1000 + i,
        name: i === 0 ? 'Zzz Owner' : `Human ${String(i).padStart(2, '0')}`,
        playerId: `human-${i}`,
        epicId: `human-${i}`,
        teamIndex: 3 + i,
        placement: i === 0 ? null : i + 1,
        kills: 10,
        isReplayOwner: i === 0,
      }),
    );
    const bots = Array.from({ length: 50 }, (_, i) =>
      bot({
        index: 2000 + i,
        name: `Bot ${String(i).padStart(2, '0')}`,
        botId: `bot-${i}`,
        playerId: `bot-${i}`,
        teamIndex: 3 + i,
      }),
    );

    const exact = buildMatch(makeRawPayload({ players: [...humans, ...bots.slice(0, 30)], teams: [] }), meta);
    expect(MAX_LOBBY_PLAYERS).toBe(100);
    expect(exact.lobby).toMatchObject({ tracked: 100, realPlayers: 70, bots: 30, overflow: 0 });
    expect(exact.players).toHaveLength(100);

    const capped = buildMatch(makeRawPayload({ players: [...humans, ...bots], teams: [] }), meta);
    expect(capped.lobby).toMatchObject({ tracked: 100, realPlayers: 70, bots: 30, overflow: 20 });
    expect(capped.players).toHaveLength(100);
    expect(capped.players[0]).toMatchObject({ name: 'Zzz Owner', isReplayOwner: true });
    expect(capped.players.filter((p) => p.isBot)).toHaveLength(30);
    expect(capped.lobby.tracked + capped.lobby.overflow).toBe(120);
  });
});


describe('owner eliminations', () => {
  it('lists finished owner eliminations with victim names and real/bot/NPC kinds', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, playerId: 'OWNER', name: 'Recorder', isReplayOwner: true }),
        makePlayer({ index: 2, playerId: 'RIVAL', name: 'Rival' }),
        makePlayer({ index: 3, playerId: 'bot-1', botId: 'bot-1', name: 'Bot Alpha', isBot: true }),
        makePlayer({ index: 4, playerId: null, botId: null, name: 'Guard', customNameOverride: 'Guard', isBot: true }),
      ],
      eliminations: [
        // Knocks are not eliminations.
        makeElimination({ time: '01:33', knocked: true, eliminatedId: 'RIVAL' }),
        // Finished elimination of a real player.
        makeElimination({ time: '01:41', elapsedMs: 101_000, eliminatedId: 'RIVAL' }),
        // Finished elimination of a bot, matched by bot ID.
        makeElimination({ time: '02:53', elapsedMs: 173_000, eliminatedId: 'bot-1', eliminatedType: 'PLAYER' }),
        // Finished elimination of an NPC (no player ID; matched by name).
        makeElimination({ time: '04:10', elapsedMs: 250_000, eliminatedId: 'Guard', eliminatedType: 'NAMED_BOT', eliminatedIsBot: true }),
        // Someone else's elimination.
        makeElimination({ time: '05:00', eliminatorId: 'RIVAL', eliminatedId: 'bot-1' }),
        // Self-elimination (storm, fall, disconnect).
        makeElimination({ time: '05:30', eliminatorId: 'OWNER', eliminatedId: 'OWNER' }),
        // Unresolved named bot keeps its event name and bot kind.
        makeElimination({ time: '06:00', eliminatedId: 'Ghost', eliminatedType: 'NAMED_BOT', eliminatedIsBot: true }),
        // Unresolved generic bot falls back to a readable name.
        makeElimination({ time: '06:30', eliminatedId: 'Bot', eliminatedType: 'BOT', eliminatedIsBot: true }),
        // Unresolved player falls back without pretending to know who it was.
        makeElimination({ time: '07:00', eliminatedId: '00000000000000000000000000000000', eliminatedType: 'PLAYER' }),
      ],
    });

    const match = buildMatch(payload, meta);
    expect(match.eliminations).toEqual([
      { time: '01:41', elapsedMs: 101_000, victimName: 'Rival', victimKind: 'real' },
      { time: '02:53', elapsedMs: 173_000, victimName: 'Bot Alpha', victimKind: 'bot' },
      { time: '04:10', elapsedMs: 250_000, victimName: 'Guard', victimKind: 'npc' },
      { time: '06:00', elapsedMs: 90_000, victimName: 'Ghost', victimKind: 'bot' },
      { time: '06:30', elapsedMs: 90_000, victimName: 'Unnamed bot', victimKind: 'bot' },
      { time: '07:00', elapsedMs: 90_000, victimName: 'Unknown player', victimKind: 'real' },
    ]);
  });

  it('matches the owner via bot ID too and returns no eliminations when the owner is missing', () => {
    const botOwner = makeRawPayload({
      players: [makePlayer({ index: 1, playerId: 'bot-owner', botId: 'bot-owner', name: 'Owner Bot', isBot: true, isReplayOwner: true })],
      eliminations: [makeElimination({ eliminatorId: 'bot-owner', eliminatorIsBot: true, eliminatedId: 'Ghost', eliminatedType: 'NAMED_BOT', eliminatedIsBot: true })],
    });
    expect(buildMatch(botOwner, meta).eliminations).toEqual([
      { time: '01:30', elapsedMs: 90_000, victimName: 'Ghost', victimKind: 'bot' },
    ]);

    const noOwner = makeRawPayload({ players: [makePlayer({ index: 1, playerId: 'RIVAL', name: 'Rival' })], eliminations: [makeElimination()] });
    expect(buildMatch(noOwner, meta).eliminations).toEqual([]);
  });

  it('tolerates snapshots without elimination events', () => {
    const payload = makeRawPayload();
    delete payload.eliminations;
    expect(buildMatch(payload, meta).eliminations).toEqual([]);
  });
});



describe('deviceBreakdown', () => {
  it('maps replay platform codes to console, PC and mobile groups', () => {
    expect(deviceForPlatform('WIN')).toBe('pc');
    expect(deviceForPlatform('mac')).toBe('pc');
    expect(deviceForPlatform('LNX')).toBe('pc');
    for (const code of ['PSN', 'PS3', 'PS4', 'PS5', 'XBL', 'X360', 'XSX', 'XBO', 'XBX']) {
      expect(deviceForPlatform(code)).toBe('console');
    }
    for (const code of ['SWT', 'AND', 'IOS', 'MOB', 'KRN']) {
      expect(deviceForPlatform(code)).toBe('mobile');
    }
    expect(deviceForPlatform(null)).toBeNull();
    expect(deviceForPlatform('   ')).toBeNull();
    expect(deviceForPlatform('UNKNOWN')).toBeNull();
  });

  it('counts all real players (owner, teammates and opponents) by device, ignoring bots and NPCs', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({ index: 1, playerId: 'OWNER', epicId: 'OWNER', name: 'Owner', isReplayOwner: true, teamIndex: 3, platform: 'WIN' }),
        makePlayer({ index: 2, playerId: 'MATE', epicId: 'MATE', name: 'Mate', teamIndex: 3, platform: 'PS5' }),
        makePlayer({ index: 3, playerId: 'CONSOLE-1', epicId: 'CONSOLE-1', name: 'Console One', teamIndex: 7, platform: 'PS5' }),
        makePlayer({ index: 4, playerId: 'CONSOLE-2', epicId: 'CONSOLE-2', name: 'Console Two', teamIndex: 7, platform: 'xsx' }),
        makePlayer({ index: 5, playerId: 'PC-1', epicId: 'PC-1', name: 'PC One', teamIndex: 8, platform: 'WIN' }),
        makePlayer({ index: 6, playerId: 'PC-2', epicId: 'PC-2', name: 'PC Two', teamIndex: 8, platform: 'MAC' }),
        makePlayer({ index: 7, playerId: 'MOBILE-1', epicId: 'MOBILE-1', name: 'Mobile One', teamIndex: 9, platform: 'SWT' }),
        makePlayer({ index: 8, playerId: 'MOBILE-2', epicId: 'MOBILE-2', name: 'Mobile Two', teamIndex: 9, platform: 'IOS' }),
        makePlayer({ index: 9, playerId: 'bot-1', botId: 'bot-1', name: 'Bot Pal', isBot: true, teamIndex: 10, platform: 'WIN' }),
        makePlayer({ index: 10, playerId: null, epicId: null, botId: null, name: 'Guard', isBot: true, teamIndex: 2, platform: 'PS5' }),
        makePlayer({ index: 11, playerId: 'ODD', epicId: 'ODD', name: 'Odd', teamIndex: 11, platform: null }),
      ],
    });

    const match = buildMatch(payload, meta);
    // Owner (WIN) and teammate (PS5) are included alongside the six opponents.
    expect(match.deviceBreakdown).toEqual({ console: 3, pc: 3, mobile: 2 });
    expect(toSummary(match).deviceBreakdown).toEqual({ console: 3, pc: 3, mobile: 2 });
  });
});

describe('eliminationBreakdown', () => {
  it('splits owner and real-teammate eliminations into real, bot and NPC victims', () => {
    const payload = makeRawPayload({
      players: [
        makePlayer({
          index: 1,
          playerId: 'OWNER-ID',
          epicId: 'OWNER-ID',
          name: 'Me',
          isReplayOwner: true,
          teamIndex: 3,
        }),
        makePlayer({ index: 2, playerId: 'MATE-ID', epicId: 'MATE-ID', name: 'Teammate', teamIndex: 3 }),
        makePlayer({
          index: 3,
          playerId: 'bot-mate',
          botId: 'bot-mate',
          name: 'Bot Mate',
          isBot: true,
          teamIndex: 3,
        }),
        makePlayer({ index: 4, playerId: 'RIVAL-ID', epicId: 'RIVAL-ID', name: 'Rival', teamIndex: 7 }),
        makePlayer({ index: 5, playerId: 'bot-1', botId: 'bot-1', name: 'Bot Bob', isBot: true, teamIndex: 8 }),
        makePlayer({
          index: 6,
          playerId: null,
          epicId: null,
          botId: null,
          name: 'Guard',
          isBot: true,
          teamIndex: 2,
        }),
        makePlayer({ index: 7, playerId: 'OTHER-ID', epicId: 'OTHER-ID', name: 'Other', teamIndex: 9 }),
      ],
      eliminations: [
        // Owner: 1 real, 1 bot, 1 NPC (knock ignored).
        makeElimination({ time: '01:00', eliminatorId: 'OWNER-ID', eliminatedId: 'RIVAL-ID' }),
        makeElimination({ time: '01:01', knocked: true, eliminatorId: 'OWNER-ID', eliminatedId: 'OTHER-ID' }),
        makeElimination({ time: '01:02', eliminatorId: 'OWNER-ID', eliminatedId: 'bot-1', eliminatedIsBot: true }),
        makeElimination({
          time: '01:03',
          eliminatorId: 'OWNER-ID',
          eliminatedId: 'Guard',
          eliminatedType: 'NAMED_BOT',
          eliminatedIsBot: true,
        }),
        // Teammate: 2 bots, 1 NPC.
        makeElimination({ time: '02:00', eliminatorId: 'MATE-ID', eliminatedId: 'bot-1', eliminatedIsBot: true }),
        makeElimination({ time: '02:01', eliminatorId: 'MATE-ID', eliminatedId: 'bot-1', eliminatedIsBot: true }),
        makeElimination({
          time: '02:02',
          eliminatorId: 'MATE-ID',
          eliminatedId: 'Guard',
          eliminatedType: 'NAMED_BOT',
          eliminatedIsBot: true,
        }),
        // Self elimination and someone else's kills are not counted.
        makeElimination({ time: '02:03', eliminatorId: 'MATE-ID', eliminatedId: 'MATE-ID' }),
        makeElimination({ time: '02:04', eliminatorId: 'OTHER-ID', eliminatedId: 'RIVAL-ID' }),
      ],
    });

    const match = buildMatch(payload, meta);
    expect(match.eliminationBreakdown).toEqual({
      owner: { real: 1, bots: 1, npcs: 1 },
      teammates: [{ playerId: 'MATE-ID', name: 'Teammate', real: 0, bots: 2, npcs: 1 }],
    });
    expect(toSummary(match).eliminationBreakdown).toEqual({
      owner: { real: 1, bots: 1, npcs: 1 },
      teammates: [{ playerId: 'MATE-ID', name: 'Teammate', real: 0, bots: 2, npcs: 1 }],
    });
  });
});

describe('eliminatedBy', () => {
  const owner = () =>
    makePlayer({
      index: 1,
      playerId: 'OWNER-ID',
      epicId: 'OWNER-ID',
      name: 'Me',
      isReplayOwner: true,
      teamIndex: 3,
    });

  it('finds who eliminated the owner, using the last finished death and resolving real/bot/NPC killers', () => {
    const payload = makeRawPayload({
      players: [
        owner(),
        makePlayer({ index: 2, playerId: 'KILLER-ID', epicId: 'KILLER-ID', name: 'Killer', teamIndex: 7 }),
        makePlayer({ index: 3, playerId: 'bot-1', botId: 'bot-1', name: 'Bot Bob', isBot: true, platform: 'PS5', teamIndex: 8 }),
        makePlayer({ index: 4, playerId: null, epicId: null, botId: null, name: 'Guard', isBot: true, teamIndex: 2 }),
        makePlayer({ index: 5, playerId: 'OTHER-ID', epicId: 'OTHER-ID', name: 'Other', teamIndex: 9 }),
      ],
      eliminations: [
        // A knock is not an elimination.
        makeElimination({ time: '04:59', knocked: true, eliminatorId: 'KILLER-ID', eliminatedId: 'OWNER-ID' }),
        // First death (before a reboot).
        makeElimination({ time: '05:00', eliminatorId: 'KILLER-ID', eliminatedId: 'OWNER-ID' }),
        // Someone else's elimination must not interfere.
        makeElimination({ time: '06:00', eliminatorId: 'KILLER-ID', eliminatedId: 'OTHER-ID' }),
        // Final death, by a bot, later in the replay.
        makeElimination({ time: '12:34', eliminatorId: 'bot-1', eliminatorIsBot: true, eliminatedId: 'OWNER-ID' }),
        // A trailing self-elimination record must not replace the player killer.
        makeElimination({ time: '13:00', eliminatorId: 'OWNER-ID', eliminatedId: 'OWNER-ID' }),
      ],
    });

    const match = buildMatch(payload, meta);
    expect(match.eliminatedBy).toEqual({ name: 'Bot Bob', kind: 'bot', platform: 'PS5', time: '12:34' });
  });

  it('resolves an NPC killer by name and falls back gracefully when no player killer exists', () => {
    const npcKill = buildMatch(
      makeRawPayload({
        players: [
          owner(),
          makePlayer({ index: 2, playerId: null, epicId: null, botId: null, name: 'Guard', isBot: true, platform: 'SWT', teamIndex: 2 }),
        ],
        eliminations: [
          makeElimination({ time: '03:00', eliminatorId: 'Guard', eliminatorType: 'NAMED_BOT', eliminatorIsBot: true, eliminatedId: 'OWNER-ID' }),
        ],
      }),
      meta,
    );
    expect(npcKill.eliminatedBy).toEqual({ name: 'Guard', kind: 'npc', platform: 'SWT', time: '03:00' });

    const selfOnly = buildMatch(
      makeRawPayload({
        players: [owner()],
        eliminations: [makeElimination({ time: '02:00', eliminatorId: 'OWNER-ID', eliminatedId: 'OWNER-ID' })],
      }),
      meta,
    );
    expect(selfOnly.eliminatedBy).toBeNull();

    const noEvents = buildMatch(makeRawPayload({ players: [owner()] }), meta);
    expect(noEvents.eliminatedBy).toBeNull();
  });

  it('keeps an unresolved named-bot killer readable', () => {
    const match = buildMatch(
      makeRawPayload({
        players: [owner()],
        eliminations: [
          makeElimination({ time: '08:00', eliminatorId: 'Ghost', eliminatorType: 'NAMED_BOT', eliminatorIsBot: true, eliminatedId: 'OWNER-ID' }),
        ],
      }),
      meta,
    );
    expect(match.eliminatedBy).toEqual({ name: 'Ghost', kind: 'bot', platform: null, time: '08:00' });
  });
});

describe('summarizeOpponents', () => {
  const baseReplay = makeRawPayload().replay;
  const owner = () =>
    makePlayer({
      index: 1,
      playerId: 'OWNER-ID',
      epicId: 'OWNER-ID',
      name: 'Me',
      isReplayOwner: true,
      teamIndex: 3,
    });
  const build = (sessionId: string, timestamp: string, players: RawPlayer[]) =>
    buildMatch(
      makeRawPayload({
        replay: { ...baseReplay, gameSessionId: sessionId, timestamp },
        players,
      }),
      { ...meta, sourceFile: `${sessionId}.replay` },
    );

  it('aggregates real opponents by player ID, not by name, and excludes teammates and AI', () => {
    const matchA = build('session-a', '2026-01-01T10:00:00.000', [
      owner(),
      // Teammate in match A: excluded even though they are real.
      makePlayer({ index: 2, playerId: 'MATE-ID', epicId: 'MATE-ID', name: 'Buddy', teamIndex: 3 }),
      makePlayer({ index: 3, playerId: 'RIVAL-A', epicId: 'RIVAL-A', name: 'Alpha', teamIndex: 7 }),
      // Duplicate entry for the same player ID must only count once in a match.
      makePlayer({ index: 4, playerId: 'RIVAL-A', epicId: 'RIVAL-A', name: 'Alpha', teamIndex: 8 }),
      makePlayer({ index: 5, playerId: 'bot-1', botId: 'bot-1', name: 'Bot Pal', isBot: true, teamIndex: 9 }),
      makePlayer({ index: 6, playerId: null, epicId: null, botId: null, name: 'Guard', isBot: true, teamIndex: 2 }),
    ]);

    const matchB = build('session-b', '2026-02-01T10:00:00.000', [
      owner(),
      // Same player ID as before, renamed; and now an opponent (not a teammate).
      makePlayer({ index: 2, playerId: 'MATE-ID', epicId: 'MATE-ID', name: 'Buddy', teamIndex: 5 }),
      makePlayer({ index: 3, playerId: 'RIVAL-A', epicId: 'RIVAL-A', name: 'Alpha Renamed', teamIndex: 5 }),
      // Different player ID that happens to share the old display name.
      makePlayer({ index: 4, playerId: 'RIVAL-B', epicId: 'RIVAL-B', name: 'Alpha', teamIndex: 6 }),
      makePlayer({ index: 5, playerId: 'RIVAL-C', epicId: 'RIVAL-C', name: 'Bravo', teamIndex: 7 }),
    ]);

    const report = summarizeOpponents([matchB, matchA]);

    expect(report.analyzedMatches).toBe(2);
    expect(report.legacyMatches).toBe(0);
    expect(report.opponents).toEqual([
      {
        playerId: 'RIVAL-A',
        name: 'Alpha Renamed',
        matches: 2,
        lastSeen: '2026-02-01T10:00:00.000',
        lastMatchId: matchB.id,
      },
      {
        playerId: 'RIVAL-B',
        name: 'Alpha',
        matches: 1,
        lastSeen: '2026-02-01T10:00:00.000',
        lastMatchId: matchB.id,
      },
      {
        playerId: 'RIVAL-C',
        name: 'Bravo',
        matches: 1,
        lastSeen: '2026-02-01T10:00:00.000',
        lastMatchId: matchB.id,
      },
      {
        playerId: 'MATE-ID',
        name: 'Buddy',
        matches: 1,
        lastSeen: '2026-02-01T10:00:00.000',
        lastMatchId: matchB.id,
      },
    ]);
  });

  it('skips legacy matches that lack stored player IDs instead of falling back to names', () => {
    const legacy = build('session-legacy', '2026-03-01T10:00:00.000', [
      owner(),
      makePlayer({ index: 2, playerId: 'RIVAL-OLD', epicId: 'RIVAL-OLD', name: 'Old Rival', teamIndex: 7 }),
    ]);
    for (const player of legacy.players) {
      delete (player as unknown as Record<string, unknown>).playerId;
    }

    const current = build('session-new', '2026-04-01T10:00:00.000', [
      owner(),
      makePlayer({ index: 2, playerId: 'RIVAL-NEW', epicId: 'RIVAL-NEW', name: 'New Rival', teamIndex: 7 }),
    ]);

    const report = summarizeOpponents([legacy, current]);
    expect(report.analyzedMatches).toBe(1);
    expect(report.legacyMatches).toBe(1);
    expect(report.opponents.map((o) => o.playerId)).toEqual(['RIVAL-NEW']);
  });

  it('skips matches without a replay owner and returns an empty report when there is nothing to aggregate', () => {
    const noOwner = build('session-no-owner', '2026-05-01T10:00:00.000', [
      makePlayer({ index: 1, playerId: 'RIVAL-1', epicId: 'RIVAL-1', name: 'Rival', teamIndex: 4 }),
    ]);
    expect(summarizeOpponents([noOwner])).toEqual({ opponents: [], analyzedMatches: 0, legacyMatches: 0 });
    expect(summarizeOpponents([])).toEqual({ opponents: [], analyzedMatches: 0, legacyMatches: 0 });
  });
});

describe('sortSummaries', () => {
  it('puts the most recently played match first and tolerates missing dates', () => {
    const older = toSummary(buildMatch(makeRawPayload(), meta));
    older.id = 'older';
    older.playedAt = '2025-01-01T10:00:00.000';
    const newer = { ...older, id: 'newer', playedAt: '2026-06-01T10:00:00.000' };
    const unknown = { ...older, id: 'unknown', playedAt: null, importedAt: '2024-01-01T00:00:00.000Z' };

    expect(sortSummaries([older, unknown, newer]).map((m) => m.id)).toEqual(['newer', 'older', 'unknown']);
  });
});
