using System.Text.Json;
using FortniteReplayReader;
using FortniteReplayReader.Models;
using FortniteReplayReader.Models.Events;
using Unreal.Core.Models.Enums;

// So Many Fn Bots replay decoder.
//
// Reads one .replay file and writes a trimmed JSON snapshot to stdout. The
// heavy lifting (decompression, decryption, network field exports, events) is
// done by FortniteReplayReader. Everything web-facing is shaped elsewhere.
//
// Usage: ReplayDecoder <path-to-replay>

if (args.Length != 1)
{
    Console.Error.WriteLine("Usage: ReplayDecoder <path-to-replay>");
    return 2;
}

var replayPath = args[0];
if (!File.Exists(replayPath))
{
    Console.Error.WriteLine("Replay file not found.");
    return 2;
}

try
{
    // Minimal parses event chunks and the player/team/game-state data we need,
    // without recording movement samples. It is the fastest useful mode.
    var reader = new ReplayReader(parseMode: ParseMode.Minimal);
    var replay = reader.ReadReplay(replayPath);

    var payload = ReplayPayload.FromReplay(replay);

    var json = JsonSerializer.SerializeToUtf8Bytes(payload, new JsonSerializerOptions(JsonSerializerDefaults.Web));
    using var stdout = Console.OpenStandardOutput();
    stdout.Write(json);
    stdout.WriteByte((byte)'\n');
    return 0;
}
catch (Exception ex)
{
    // Keep error output on a single readable line. The server shows this to the user.
    Console.Error.WriteLine($"Could not decode replay: {ex.Message}");
    return 1;
}

internal sealed record ReplayPayload(
    int SchemaVersion,
    string ParserLibraryVersion,
    ReplayDto Replay,
    StatsDto? Stats,
    PlayerDto[] Players,
    TeamDto[] Teams,
    EliminationDto[] Eliminations)
{
    public const int CurrentSchemaVersion = 2;

    public static ReplayPayload FromReplay(FortniteReplay replay)
    {
        var info = replay.Info;
        var header = replay.Header;
        var game = replay.GameData;

        var replayDto = new ReplayDto(
            FriendlyName: info?.FriendlyName,
            Timestamp: info?.Timestamp,
            DurationMs: info?.LengthInMs ?? 0,
            IsEncrypted: info?.IsEncrypted ?? false,
            IsCompressed: info?.IsCompressed ?? false,
            IsLive: info?.IsLive ?? false,
            Guid: header?.Guid,
            Branch: header?.Branch,
            Platform: header?.Platform,
            Ue4Version: header?.UE4Version ?? 0,
            Ue5Version: header?.UE5Version ?? 0,
            EngineNetworkVersion: header is null ? 0 : (int)header.EngineNetworkVersion,
            GameSessionId: game?.GameSessionId,
            StartedAtUtc: game?.UtcTimeStartedMatch,
            MatchEndTime: game?.MatchEndTime,
            Playlist: game?.CurrentPlaylist,
            Map: game?.MapInfo,
            MaxPlayers: game?.MaxPlayers,
            TeamSize: game?.TeamSize,
            TotalTeams: game?.TotalTeams,
            TotalBots: game?.TotalBots,
            WinningTeam: game?.WinningTeam,
            RecorderId: game?.RecorderId is null ? null : (long?)game.RecorderId.Value);

        var players = (replay.PlayerData ?? Enumerable.Empty<PlayerData>())
            .Select(PlayerDto.FromPlayer)
            .ToArray();

        var teams = (replay.TeamData ?? Enumerable.Empty<TeamData>())
            .Select(t => new TeamDto(
                TeamIndex: t.TeamIndex,
                Placement: t.Placement,
                TeamKills: t.TeamKills,
                PartyOwnerId: t.PartyOwnerId,
                PlayerIds: (t.PlayerIds ?? new List<int?>()).ToArray(),
                PlayerNames: (t.PlayerNames ?? new List<string?>()).ToArray()))
            .ToArray();

        var eliminations = (replay.Eliminations ?? Enumerable.Empty<PlayerElimination>())
            .Select(e => new EliminationDto(
                Time: e.Time,
                ElapsedMs: e.Info is null ? null : e.Info.StartTime,
                GunType: e.GunType,
                Knocked: e.Knocked,
                EliminatorId: e.EliminatorInfo?.Id,
                EliminatorType: e.EliminatorInfo?.PlayerType.ToString(),
                EliminatorIsBot: e.EliminatorInfo?.IsBot ?? false,
                EliminatedId: e.EliminatedInfo?.Id,
                EliminatedType: e.EliminatedInfo?.PlayerType.ToString(),
                EliminatedIsBot: e.EliminatedInfo?.IsBot ?? false))
            .ToArray();

        return new ReplayPayload(
            SchemaVersion: CurrentSchemaVersion,
            ParserLibraryVersion: typeof(ReplayReader).Assembly.GetName().Version?.ToString() ?? "unknown",
            Replay: replayDto,
            Stats: replay.Stats is null ? null : StatsDto.FromStats(replay.Stats),
            Players: players,
            Teams: teams,
            Eliminations: eliminations);
    }
}

internal sealed record ReplayDto(
    string? FriendlyName,
    DateTime? Timestamp,
    uint DurationMs,
    bool IsEncrypted,
    bool IsCompressed,
    bool IsLive,
    string? Guid,
    string? Branch,
    string? Platform,
    uint Ue4Version,
    uint Ue5Version,
    int EngineNetworkVersion,
    string? GameSessionId,
    DateTime? StartedAtUtc,
    float? MatchEndTime,
    string? Playlist,
    string? Map,
    int? MaxPlayers,
    int? TeamSize,
    int? TotalTeams,
    int? TotalBots,
    uint? WinningTeam,
    long? RecorderId);

internal sealed record StatsDto(
    uint Eliminations,
    float Accuracy,
    uint Assists,
    uint WeaponDamage,
    uint OtherDamage,
    uint DamageToPlayers,
    uint Revives,
    uint DamageTaken,
    uint DamageToStructures,
    uint MaterialsGathered,
    uint MaterialsUsed,
    uint TotalTraveled)
{
    public static StatsDto FromStats(Stats stats) => new(
        Eliminations: stats.Eliminations,
        Accuracy: stats.Accuracy,
        Assists: stats.Assists,
        WeaponDamage: stats.WeaponDamage,
        OtherDamage: stats.OtherDamage,
        DamageToPlayers: stats.DamageToPlayers,
        Revives: stats.Revives,
        DamageTaken: stats.DamageTaken,
        DamageToStructures: stats.DamageToStructures,
        MaterialsGathered: stats.MaterialsGathered,
        MaterialsUsed: stats.MaterialsUsed,
        TotalTraveled: stats.TotalTraveled);
}

internal sealed record EliminationDto(
    string? Time,
    uint? ElapsedMs,
    int GunType,
    bool Knocked,
    string? EliminatorId,
    string? EliminatorType,
    bool EliminatorIsBot,
    string? EliminatedId,
    string? EliminatedType,
    bool EliminatedIsBot);

internal sealed record PlayerDto(
    int? Index,
    string? PlayerId,
    string? Name,
    string? CustomNameOverride,
    string? StreamerName,
    bool IsBot,
    string? BotId,
    string? EpicId,
    string? PlatformUniqueNetId,
    string? Platform,
    int? TeamIndex,
    int? Placement,
    uint? Kills,
    uint? TeamKills,
    int? Level,
    bool IsReplayOwner,
    bool IsPartyLeader,
    bool? IsUsingAnonymousMode,
    bool? IsUsingStreamerMode,
    bool? Disconnected,
    int? DeathCause,
    double? DeathTime,
    uint? RebootCounter)
{
    public static PlayerDto FromPlayer(PlayerData p)
    {
        double? deathTime = p.DeathTimeDouble ?? p.DeathTime;

        // IsBot is FortniteReplayReader's PlayerData.IsBot, which is read
        // directly from the replay's FortPlayerState.bIsABot flag. It is true
        // for scripted NPCs as well as real AI bots, so BotId (the player
        // state's BotUniqueId) is emitted alongside it: only bots carry a
        // BotUniqueId, while NPCs leave it null and use a name override.
        return new PlayerDto(
            Index: p.Id,
            PlayerId: p.PlayerId,
            Name: p.PlayerName ?? p.PlayerNameCustomOverride ?? p.StreamerModeName,
            CustomNameOverride: p.PlayerNameCustomOverride,
            StreamerName: p.StreamerModeName,
            IsBot: p.IsBot,
            BotId: p.BotId,
            EpicId: p.EpicId,
            PlatformUniqueNetId: p.PlatformUniqueNetId,
            Platform: p.Platform,
            TeamIndex: p.TeamIndex,
            Placement: p.Placement,
            Kills: p.Kills,
            TeamKills: p.TeamKills,
            Level: p.Level,
            IsReplayOwner: p.IsReplayOwner,
            IsPartyLeader: p.IsPartyLeader,
            IsUsingAnonymousMode: p.IsUsingAnonymousMode,
            IsUsingStreamerMode: p.IsUsingStreamerMode,
            Disconnected: p.Disconnected,
            DeathCause: p.DeathCause,
            DeathTime: deathTime,
            RebootCounter: p.RebootCounter);
    }
}

internal sealed record TeamDto(
    int? TeamIndex,
    int? Placement,
    uint? TeamKills,
    int? PartyOwnerId,
    int?[] PlayerIds,
    string?[] PlayerNames);
