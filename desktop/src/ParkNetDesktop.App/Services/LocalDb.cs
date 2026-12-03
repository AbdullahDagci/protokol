using System.IO;
using Dapper;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Lokal SQLite — geçiş kayıtları (offline kuyruk) + master data cache (izinli plakalar, kara liste,
/// kameralar, kullanıcılar). Şubeye ait tüm sorgular branch_id ile filtrelenir (şube izolasyonu).
/// </summary>
public class LocalDb
{
    private readonly string _connectionString;
    private readonly ILogger<LocalDb> _log;
    // Bu PC'de appsettings "Branches" ile tanımlı şubeler — tek şubeli kurulumda eski (şubesiz) satırları sahiplendirmek için.
    private readonly List<string> _configBranchIds;

    public LocalDb(IConfiguration config, ILogger<LocalDb> log)
    {
        _log = log;
        var raw = config["Sync:DbPath"] ?? "%APPDATA%/ParkNetDesktop/local.db";
        var path = Environment.ExpandEnvironmentVariables(raw.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        _connectionString = $"Data Source={path};Pooling=True";
        _configBranchIds = config.GetSection("Branches").GetChildren()
            .Select(s => s["Id"] ?? "")
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .ToList();
        Initialize();
    }

    private SqliteConnection Open() => new SqliteConnection(_connectionString);

    private static string NormPlate(string? plate) => (plate ?? "").Replace(" ", "").ToUpperInvariant();

    private void Initialize()
    {
        using var con = Open();
        con.Open();
        con.Execute(@"
            CREATE TABLE IF NOT EXISTS vehicle_logs (
                id TEXT PRIMARY KEY,
                branch_id TEXT NOT NULL,
                gate_id TEXT,
                plate_number TEXT NOT NULL,
                original_plate_number TEXT,
                entry_time TEXT NOT NULL,
                exit_time TEXT,
                duration INTEGER,
                status TEXT NOT NULL,
                notes TEXT,
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_vlog_synced ON vehicle_logs(synced);
            CREATE INDEX IF NOT EXISTS idx_vlog_plate ON vehicle_logs(plate_number);

            -- İzinli plakalar cache — şube bazlı (aynı plaka birden çok şubede izinli olabilir).
            -- plate_number normalize (boşluksuz, büyük harf) saklanır.
            CREATE TABLE IF NOT EXISTS free_plates_branch_cache (
                branch_id TEXT NOT NULL,
                plate_number TEXT NOT NULL,
                name TEXT,
                reason TEXT,
                description TEXT,
                institution_name TEXT,
                company_name TEXT,
                cached_at TEXT NOT NULL,
                PRIMARY KEY (branch_id, plate_number)
            );

            CREATE TABLE IF NOT EXISTS blacklist_cache (
                plate_number TEXT PRIMARY KEY,
                reason TEXT,
                notes TEXT,
                cached_at TEXT NOT NULL
            );

            -- Operatörce yönetilen kara liste (blacklist_cache backend'in salt-okunur aynası;
            -- bu tablo lokal CRUD içindir, synced=0 olanlar backend'e push edilir; is_active=0 = silindi).
            CREATE TABLE IF NOT EXISTS blacklist_local (
                id TEXT PRIMARY KEY,
                plate_number TEXT NOT NULL,
                reason TEXT,
                notes TEXT,
                is_active INTEGER DEFAULT 1,
                source TEXT,
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            -- Lokal kamera tablosu: desktop self-sufficient için kameralar burada yönetilir.
            -- Backend ile bidirectional sync (online ise) — synced=0 olanlar push edilir.
            CREATE TABLE IF NOT EXISTS cameras_local (
                id TEXT PRIMARY KEY,            -- backend uuid veya lokal Guid
                branch_id TEXT NOT NULL,
                gate_id TEXT,
                name TEXT NOT NULL,
                ip_address TEXT NOT NULL,
                port INTEGER DEFAULT 80,
                username TEXT DEFAULT 'admin',
                password TEXT,
                type TEXT NOT NULL,             -- ENTRY | EXIT | BOTH
                output_id INTEGER DEFAULT 1,
                is_active INTEGER DEFAULT 1,
                source TEXT,                    -- 'backend' | 'local' | 'edited'
                synced INTEGER DEFAULT 1,       -- 0 ise SyncService push edecek
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_cam_ip ON cameras_local(ip_address);
            CREATE INDEX IF NOT EXISTS idx_cam_synced ON cameras_local(synced);

            -- Lokal kullanıcı tablosu (offline auth)
            -- BCrypt password hash, role bazlı yetki. Backend ile sync olabilir (best-effort).
            CREATE TABLE IF NOT EXISTS users_local (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                username TEXT,             -- kısa kullanıcı adı ile giriş (opsiyonel, küçük harf)
                name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL,        -- ADMIN | MANAGER | OPERATOR
                branch_id TEXT,            -- eski tek-şube alanı (uyumluluk): atanmış ilk şube
                is_active INTEGER DEFAULT 1,
                source TEXT,               -- 'seed' | 'local' | 'backend' | 'edited'
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            -- Lokal şube tablosu (offline branch CRUD)
            -- appsettings.json'a ek olarak burada da tutulur; UUID'leri lokal üretilir.
            CREATE TABLE IF NOT EXISTS branches_local (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                address TEXT,
                city TEXT,
                district TEXT,
                capacity INTEGER,
                is_active INTEGER DEFAULT 1,
                source TEXT,               -- 'seed' | 'local' | 'backend' | 'edited'
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        ");

        // Mevcut DB'ye gate_id sütunu yoksa ekle (in-place migration)
        TryAddColumn(con, "vehicle_logs", "gate_id", "TEXT");
        // Lokal foto path'leri (ANPR snapshot ile kaydedilir)
        TryAddColumn(con, "vehicle_logs", "entry_image_path", "TEXT");
        TryAddColumn(con, "vehicle_logs", "exit_image_path", "TEXT");
        // Fotoğraf merkeze gönderildi mi (0=hayır → backfill gönderir). Eski kayıtlarda 0 → geriye dönük yüklenir.
        TryAddColumn(con, "vehicle_logs", "image_synced", "INTEGER DEFAULT 0");
        // Kullanıcı adı ile giriş — eski DB'lere sonradan eklenir
        TryAddColumn(con, "users_local", "username", "TEXT");
        con.Execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users_local(username) WHERE username IS NOT NULL;");
        // Kullanıcının atanmış TÜM şubeleri (virgülle ayrılmış id listesi; ADMIN için boş) — şube izolasyonu
        TryAddColumn(con, "users_local", "branch_ids", "TEXT");
        // Kara liste şube izolasyonu — lokal kayıtlar ve cache satırları şubeye bağlanır
        TryAddColumn(con, "blacklist_local", "branch_id", "TEXT");
        TryAddColumn(con, "blacklist_cache", "branch_id", "TEXT");

        // Tek şubeli kurulum: şubesiz eski satırları bu şubeye bağla (idempotent — yalnız NULL olanlar).
        if (_configBranchIds.Count == 1)
        {
            var only = _configBranchIds[0];
            con.Execute("UPDATE blacklist_local SET branch_id = @only WHERE branch_id IS NULL;", new { only });
            con.Execute("UPDATE blacklist_cache SET branch_id = @only WHERE branch_id IS NULL;", new { only });
            MigrateLegacyFreePlates(con, only);
        }

        _log.LogInformation("[LocalDb] SQLite hazır: {cs}", _connectionString);
    }

    /// <summary>Eski sürümün şubesiz izinli plaka cache'ini (free_plates_cache, varsa) tek şubeli kurulumda yeni
    /// şube-bazlı cache'e bir kez kopyalar — güncelleme sonrası ilk açılış çevrimdışıysa plakalar tanınmaya devam etsin.</summary>
    private void MigrateLegacyFreePlates(SqliteConnection con, string branchId)
    {
        try
        {
            var legacyExists = con.QueryFirstOrDefault<long>(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='free_plates_cache'");
            if (legacyExists == 0) return;
            var hasNew = con.QueryFirstOrDefault<long>("SELECT COUNT(*) FROM free_plates_branch_cache");
            if (hasNew > 0) return;
            var n = con.Execute(@"
                INSERT OR IGNORE INTO free_plates_branch_cache (branch_id, plate_number, reason, description, cached_at)
                SELECT @branchId, REPLACE(UPPER(plate_number),' ',''), reason, description, cached_at FROM free_plates_cache;",
                new { branchId });
            if (n > 0) _log.LogInformation("[LocalDb] {n} izinli plaka eski cache'ten şube cache'ine kopyalandı", n);
        }
        catch (Exception ex) { _log.LogWarning(ex, "[LocalDb] Eski izinli plaka cache kopyalama hatası"); }
    }

    private void TryAddColumn(SqliteConnection con, string table, string column, string type)
    {
        var exists = con.QueryFirstOrDefault<long>(
            "SELECT COUNT(*) FROM pragma_table_info(@table) WHERE name = @column",
            new { table, column });
        if (exists == 0)
        {
            con.Execute($"ALTER TABLE {table} ADD COLUMN {column} {type};");
            _log.LogInformation("[LocalDb] {t}.{c} sütunu eklendi", table, column);
        }
    }

    // ========== VehicleLog ==========

    private const string VehicleLogCols = @"
        id AS Id, branch_id AS BranchId, gate_id AS GateId, plate_number AS PlateNumber,
        original_plate_number AS OriginalPlateNumber, entry_time AS EntryTime, exit_time AS ExitTime,
        duration AS Duration, status AS Status, notes AS Notes,
        entry_image_path AS EntryImagePath, exit_image_path AS ExitImagePath,
        synced AS Synced, created_at AS CreatedAt, updated_at AS UpdatedAt";

    public async Task SaveVehicleLogAsync(VehicleLog log)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO vehicle_logs (id, branch_id, gate_id, plate_number, original_plate_number, entry_time, exit_time, duration, status, notes, entry_image_path, exit_image_path, synced, created_at, updated_at)
            VALUES (@Id, @BranchId, @GateId, @PlateNumber, @OriginalPlateNumber, @EntryTime, @ExitTime, @Duration, @Status, @Notes, @EntryImagePath, @ExitImagePath, @Synced, @CreatedAt, @UpdatedAt)
            ON CONFLICT(id) DO UPDATE SET
                exit_time=excluded.exit_time, duration=excluded.duration,
                status=excluded.status, notes=excluded.notes,
                entry_image_path=COALESCE(excluded.entry_image_path, vehicle_logs.entry_image_path),
                exit_image_path=COALESCE(excluded.exit_image_path, vehicle_logs.exit_image_path),
                updated_at=excluded.updated_at;
        ", log);
    }

    /// <summary>VehicleLog'un foto path'lerini günceller (ANPR snapshot diske yazıldıktan sonra).</summary>
    public async Task UpdateVehicleLogImagePathAsync(string id, string? entryImagePath = null, string? exitImagePath = null)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            UPDATE vehicle_logs SET
              entry_image_path = COALESCE(@entry, entry_image_path),
              exit_image_path = COALESCE(@exit, exit_image_path),
              image_synced = 0,   -- yeni/güncel foto → merkeze (yeniden) gönderilmeli
              updated_at = @now
            WHERE id = @id;",
            new { id, entry = entryImagePath, exit = exitImagePath, now = DateTime.Now.ToString("o") });
    }

    /// <summary>Merkeze gönderilmemiş kayıtlar (tüm şubeler — SyncService her kaydı KENDİ şubesiyle gönderir).</summary>
    public async Task<List<VehicleLog>> GetUnsyncedVehicleLogsAsync()
    {
        using var con = Open();
        // Açık alias: Dapper underscore eşlemesi kapalı; SELECT * çok-kelimeli kolonları (plate_number vb.) map etmez.
        var rows = await con.QueryAsync<VehicleLog>(
            $"SELECT {VehicleLogCols} FROM vehicle_logs WHERE synced = 0 ORDER BY created_at");
        return rows.ToList();
    }

    public async Task MarkVehicleLogSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE vehicle_logs SET synced = 1 WHERE id = @id", new { id });
    }

    /// <summary>Fotoğraf merkeze gönderildi olarak işaretler (transactions ya da backfill ile).</summary>
    public async Task MarkImageSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE vehicle_logs SET image_synced = 1 WHERE id = @id", new { id });
    }

    /// <summary>Geriye dönük foto gönderimi için: log'u zaten merkeze gitmiş (synced=1) ama fotoğrafı henüz
    /// gönderilmemiş (image_synced=0) ve diskte foto path'i olan kayıtlar. En yeni önce.</summary>
    public async Task<List<VehicleLog>> GetLogsNeedingImageBackfillAsync(int limit = 5000)
    {
        using var con = Open();
        var rows = await con.QueryAsync<VehicleLog>($@"
            SELECT {VehicleLogCols}
            FROM vehicle_logs
            WHERE synced = 1 AND COALESCE(image_synced, 0) = 0
              AND (entry_image_path IS NOT NULL OR exit_image_path IS NOT NULL)
            ORDER BY created_at DESC
            LIMIT @limit", new { limit });
        return rows.ToList();
    }

    /// <summary>Şubede içerideki (EXITED olmayan) en güncel kayıt — PARKED öncelikli.</summary>
    public async Task<VehicleLog?> FindParkedByPlateAsync(string branchId, string plate)
    {
        var clean = NormPlate(plate);
        using var con = Open();
        var sql = $@"SELECT {VehicleLogCols}
                    FROM vehicle_logs
                    WHERE branch_id = @branchId AND REPLACE(UPPER(plate_number), ' ', '') = @clean
                      AND status <> 'EXITED'
                    ORDER BY status='PARKED' DESC, created_at DESC
                    LIMIT 1";
        return await con.QueryFirstOrDefaultAsync<VehicleLog>(sql, new { branchId, clean });
    }

    /// <summary>
    /// Lokal vehicle_log'un plakasını düzeltir (OKUNAMADI → gerçek plaka). Orijinali
    /// original_plate_number'da korur, synced=0 yapar (push düzeltilmiş plakayı backend'e taşır).
    /// </summary>
    public async Task UpdateVehicleLogPlateAsync(string id, string newPlate)
    {
        var clean = NormPlate(newPlate);
        using var con = Open();
        await con.ExecuteAsync(@"
            UPDATE vehicle_logs
            SET original_plate_number = COALESCE(original_plate_number, plate_number),
                plate_number = @clean,
                synced = 0,
                updated_at = @now
            WHERE id = @id",
            new { id, clean, now = DateTime.Now.ToString("o") });
    }

    /// <summary>
    /// AnprView için aktif şubenin lokal kayıt listesi. İzinli plaka bilgisi şubenin cache'inden eklenir.
    /// </summary>
    public async Task<List<VehicleLogFull>> GetRecentVehicleLogsAsync(string branchId, int sinceHours = 48, int limit = 500)
    {
        // DateTime parametresi Sqlite'a vehicle_logs kolonlarıyla AYNI formatta ("yyyy-MM-dd HH:mm:ss...")
        // bağlanır — string karşılaştırması böylece sınır gününde de doğru çalışır.
        var since = DateTime.Now.AddHours(-sinceHours);
        using var con = Open();
        // İçerideki araçlar yaşına bakılmaksızın listelenir (doluluk doğru kalsın);
        // ÇIKMIŞ kayıtlar ise çıkış zamanı pencere içindeyse gösterilir — eski çıkışlar hiç gelmez.
        var sql = @"SELECT v.id AS Id, v.plate_number AS PlateNumber, v.original_plate_number AS OriginalPlateNumber,
                           v.entry_time AS EntryTime, v.exit_time AS ExitTime, v.duration AS Duration,
                           v.status AS Status, v.notes AS Notes,
                           v.entry_image_path AS EntryImagePath, v.exit_image_path AS ExitImagePath,
                           v.created_at AS CreatedAt, v.updated_at AS UpdatedAt, v.branch_id AS BranchId,
                           fp.plate_number AS FreePlateNumber, fp.name AS FreePlateName,
                           fp.institution_name AS InstitutionName, fp.company_name AS CompanyName
                    FROM vehicle_logs v
                    LEFT JOIN free_plates_branch_cache fp
                           ON fp.branch_id = v.branch_id
                          AND fp.plate_number = REPLACE(UPPER(v.plate_number), ' ', '')
                    WHERE v.branch_id = @branchId
                      AND (v.status != 'EXITED' OR COALESCE(v.exit_time, v.created_at) >= @since)
                    ORDER BY v.created_at DESC
                    LIMIT @limit";
        var rows = await con.QueryAsync<VehicleLogFull>(sql, new { branchId, since, limit });
        return rows.ToList();
    }

    /// <summary>Lokal günlük özet (backend raporu alınamazsa): bugünkü giriş/çıkış ve içerideki araç sayısı.</summary>
    public async Task<(int entries, int exits, int inside)> GetTodayCountsAsync(string branchId)
    {
        var today = DateTime.Today;
        using var con = Open();
        var entries = await con.ExecuteScalarAsync<long>(
            "SELECT COUNT(*) FROM vehicle_logs WHERE branch_id = @branchId AND entry_time >= @today", new { branchId, today });
        var exits = await con.ExecuteScalarAsync<long>(
            "SELECT COUNT(*) FROM vehicle_logs WHERE branch_id = @branchId AND status = 'EXITED' AND exit_time >= @today", new { branchId, today });
        var inside = await con.ExecuteScalarAsync<long>(
            "SELECT COUNT(*) FROM vehicle_logs WHERE branch_id = @branchId AND status <> 'EXITED'", new { branchId });
        return ((int)entries, (int)exits, (int)inside);
    }

    public async Task UpdateVehicleLogStatusAsync(string id, string status, DateTime? exitTime = null, int? duration = null, string? appendNote = null)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            UPDATE vehicle_logs SET
              status = @status,
              exit_time = COALESCE(@exit, exit_time),
              duration = COALESCE(@duration, duration),
              notes = CASE WHEN @note IS NULL THEN notes
                           WHEN notes IS NULL OR notes = '' THEN @note
                           ELSE notes || ' | ' || @note END,
              updated_at = @now,
              synced = 0
            WHERE id = @id;",
            new
            {
                id, status,
                exit = exitTime?.ToString("o"),
                duration,
                note = appendNote,
                now = DateTime.Now.ToString("o"),
            });
    }

    // ========== İzinli Plaka Cache (şube bazlı) ==========

    /// <summary>Şubenin izinli plaka cache'ini backend listesiyle değiştirir (yalnız o şubenin satırları).</summary>
    public async Task UpsertFreePlatesAsync(string branchId, IEnumerable<FreePlateDto> list)
    {
        if (string.IsNullOrEmpty(branchId)) return;
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM free_plates_branch_cache WHERE branch_id = @branchId;", new { branchId }, tx);
        var now = DateTime.UtcNow.ToString("o");
        foreach (var f in list)
        {
            var plate = NormPlate(f.PlateNumber);
            if (plate.Length == 0) continue;
            await con.ExecuteAsync(@"
                INSERT OR REPLACE INTO free_plates_branch_cache
                    (branch_id, plate_number, name, reason, description, institution_name, company_name, cached_at)
                VALUES (@branchId, @plate, @Name, @Reason, @Description, @InstitutionName, @CompanyName, @now);",
                new { branchId, plate, f.Name, f.Reason, f.Description, f.InstitutionName, f.CompanyName, now }, tx);
        }
        tx.Commit();
    }

    /// <summary>Plaka şubede izinli mi? İzinliyse kurum/şirket/ad bilgisiyle döner; değilse PlateInfo.None.</summary>
    public async Task<PlateInfo> GetPlateInfoAsync(string branchId, string plate)
    {
        var norm = NormPlate(plate);
        if (norm.Length == 0 || string.IsNullOrEmpty(branchId)) return PlateInfo.None;
        using var con = Open();
        var fp = await con.QueryFirstOrDefaultAsync(@"
            SELECT name, institution_name, company_name, description
            FROM free_plates_branch_cache WHERE branch_id = @branchId AND plate_number = @norm LIMIT 1",
            new { branchId, norm });
        if (fp is null) return PlateInfo.None;
        return new PlateInfo(PlateKind.FreePlate,
            fp.name as string, fp.institution_name as string, fp.company_name as string, fp.description as string);
    }

    /// <summary>Şubenin cache'lenmiş izinli plakaları — lokal-first liste (JWT gerekmez; sync ile x-api-key'den dolu).</summary>
    public async Task<List<FreePlateFull>> GetCachedFreePlatesAsync(string branchId)
    {
        using var con = Open();
        var rows = await con.QueryAsync(@"
            SELECT plate_number, name, reason, description, institution_name, company_name
            FROM free_plates_branch_cache WHERE branch_id = @branchId ORDER BY plate_number", new { branchId });
        var list = new List<FreePlateFull>();
        foreach (var r in rows)
        {
            string? inst = r.institution_name as string;
            string? comp = r.company_name as string;
            list.Add(new FreePlateFull
            {
                PlateNumber = (string)r.plate_number,
                Name = r.name as string,
                Reason = r.reason as string,
                Description = r.description as string,
                Institution = string.IsNullOrEmpty(inst) ? null : new NamedRef(null, inst),
                Company = string.IsNullOrEmpty(comp) ? null : new NamedRef(null, comp),
            });
        }
        return list;
    }

    // ========== Kara Liste Cache (aktif şube) ==========

    public async Task UpsertBlacklistAsync(string branchId, IEnumerable<BlacklistDto> list)
    {
        if (string.IsNullOrEmpty(branchId)) return;
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        // PK plaka olduğundan cache tek şubeyi tutar; satırlar branch_id ile etiketlenir ve sorgular bununla filtreler.
        await con.ExecuteAsync("DELETE FROM blacklist_cache;", transaction: tx);
        foreach (var b in list)
        {
            var plate = NormPlate(b.PlateNumber);
            if (plate.Length == 0) continue;
            await con.ExecuteAsync(@"
                INSERT OR REPLACE INTO blacklist_cache (plate_number, reason, notes, branch_id, cached_at)
                VALUES (@plate, @Reason, @Notes, @branchId, @Now);",
                new { plate, b.Reason, b.Notes, branchId, Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    /// <summary>
    /// Plaka şubenin kara listesinde mi? Değilse null, ise (Reason, Notes) döner.
    /// Lokal kayıt (operatör) önceliklidir: aktif lokal → eşleşme; pasif lokal (silinmiş) → null (cache'i bastırır).
    /// Lokal yoksa backend cache'e bakılır.
    /// </summary>
    public async Task<BlacklistMatch?> IsBlacklistedAsync(string branchId, string plate)
    {
        var norm = NormPlate(plate);
        if (norm.Length == 0 || string.IsNullOrEmpty(branchId)) return null;
        using var con = Open();

        var local = await con.QueryFirstOrDefaultAsync(
            @"SELECT reason AS Reason, notes AS Notes, is_active AS IsActive FROM blacklist_local
              WHERE branch_id = @branchId AND REPLACE(UPPER(plate_number),' ','') = @norm
              ORDER BY updated_at DESC LIMIT 1",
            new { branchId, norm });
        if (local is not null)
        {
            if (Convert.ToInt64(local.IsActive) != 1) return null; // operatör çıkarmış → kara listede değil
            string? lr = local.Reason as string;
            string? ln = local.Notes as string;
            return new BlacklistMatch(string.IsNullOrWhiteSpace(lr) ? "Kara liste" : lr!, ln);
        }

        var row = await con.QueryFirstOrDefaultAsync(
            "SELECT reason AS Reason, notes AS Notes FROM blacklist_cache WHERE branch_id = @branchId AND plate_number = @norm",
            new { branchId, norm });
        if (row is null) return null;
        string? reason = row.Reason as string;
        string? notes = row.Notes as string;
        return new BlacklistMatch(string.IsNullOrWhiteSpace(reason) ? "Kara liste" : reason!, notes);
    }

    // ---- Lokal kara liste yönetimi (blacklist_local — operatör CRUD, sync ile push) ----

    public async Task<List<BlacklistLocal>> GetAllLocalBlacklistAsync(string branchId)
    {
        using var con = Open();
        var rows = await con.QueryAsync(
            "SELECT id, plate_number, reason, notes, is_active FROM blacklist_local WHERE branch_id = @branchId ORDER BY plate_number",
            new { branchId });
        return MapLocalBlacklist(rows);
    }

    /// <summary>Şubenin push bekleyen lokal kara liste kayıtları.</summary>
    public async Task<List<BlacklistLocal>> GetUnsyncedLocalBlacklistAsync(string branchId)
    {
        using var con = Open();
        var rows = await con.QueryAsync(
            "SELECT id, plate_number, reason, notes, is_active FROM blacklist_local WHERE synced = 0 AND branch_id = @branchId",
            new { branchId });
        return MapLocalBlacklist(rows);
    }

    private static List<BlacklistLocal> MapLocalBlacklist(IEnumerable<dynamic> rows)
    {
        var list = new List<BlacklistLocal>();
        foreach (var r in rows)
        {
            list.Add(new BlacklistLocal
            {
                Id = (string)r.id,
                PlateNumber = (string)r.plate_number,
                Reason = (r.reason as string) ?? "",
                Notes = r.notes as string,
                IsActive = Convert.ToInt64(r.is_active) == 1,
            });
        }
        return list;
    }

    public async Task UpsertLocalBlacklistAsync(string branchId, BlacklistLocal b)
    {
        if (string.IsNullOrEmpty(branchId)) throw new InvalidOperationException("Aktif şube yok");
        using var con = Open();
        // Başka şubenin kaydı güncellenemez (WHERE branch_id eşleşmesi).
        await con.ExecuteAsync(@"
            INSERT INTO blacklist_local (id, plate_number, reason, notes, is_active, source, synced, branch_id, created_at, updated_at)
            VALUES (@Id, @PlateNumber, @Reason, @Notes, 1, 'local', 0, @branchId, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                plate_number=excluded.plate_number, reason=excluded.reason, notes=excluded.notes,
                is_active=1, synced=0, updated_at=excluded.updated_at
            WHERE blacklist_local.branch_id = excluded.branch_id;",
            new
            {
                b.Id,
                PlateNumber = NormPlate(b.PlateNumber),
                b.Reason,
                b.Notes,
                branchId,
                Now = DateTime.Now.ToString("o"),
            });
    }

    /// <summary>Lokal kaydı pasifleştir (soft delete) — sync ile backend'de de iptal edilir.</summary>
    public async Task DeleteLocalBlacklistAsync(string branchId, string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE blacklist_local SET is_active=0, synced=0, updated_at=@now WHERE id=@id AND branch_id=@branchId",
            new { id, branchId, now = DateTime.Now.ToString("o") });
    }

    /// <summary>Backend (cache) kaydını plaka üzerinden çıkar: pasif lokal tombstone oluştur/güncelle (cache'i bastırır + push'ta iptal).</summary>
    public async Task SoftDeleteBlacklistByPlateAsync(string branchId, string plate, string? reason, string? notes)
    {
        var norm = NormPlate(plate);
        if (norm.Length == 0 || string.IsNullOrEmpty(branchId)) return;
        using var con = Open();
        var now = DateTime.Now.ToString("o");
        var affected = await con.ExecuteAsync(
            "UPDATE blacklist_local SET is_active=0, synced=0, updated_at=@now WHERE branch_id=@branchId AND REPLACE(UPPER(plate_number),' ','')=@norm",
            new { norm, branchId, now });
        if (affected == 0)
        {
            await con.ExecuteAsync(@"
                INSERT INTO blacklist_local (id, plate_number, reason, notes, is_active, source, synced, branch_id, created_at, updated_at)
                VALUES (@id, @norm, @reason, @notes, 0, 'edited', 0, @branchId, @now, @now)",
                new { id = Guid.NewGuid().ToString(), norm, reason, notes, branchId, now });
        }
    }

    public async Task MarkLocalBlacklistSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE blacklist_local SET synced=1 WHERE id=@id", new { id });
    }

    /// <summary>Şubenin cache'lenmiş kara liste plakaları — lokal-first liste (JWT gerekmez; sync ile x-api-key'den dolu).</summary>
    public async Task<List<BlacklistDto>> GetCachedBlacklistAsync(string branchId)
    {
        using var con = Open();
        var rows = await con.QueryAsync(
            "SELECT plate_number, reason, notes FROM blacklist_cache WHERE branch_id = @branchId ORDER BY plate_number",
            new { branchId });
        var list = new List<BlacklistDto>();
        foreach (var r in rows)
            list.Add(new BlacklistDto((string)r.plate_number, r.reason as string, r.notes as string));
        return list;
    }

    // ========== Kamera CRUD (lokal kaynak) ==========

    public async Task<List<CameraInfo>> GetCamerasAsync(string branchId)
    {
        using var con = Open();
        var sql = @"SELECT id AS Id, name AS Name, ip_address AS IpAddress, port AS Port,
                           username AS Username, password AS Password, type AS Type,
                           output_id AS OutputId
                    FROM cameras_local
                    WHERE branch_id = @branchId AND is_active = 1
                    ORDER BY type, ip_address";
        var rows = await con.QueryAsync<CameraInfo>(sql, new { branchId });
        return rows.ToList();
    }

    public async Task<List<CameraRecord>> GetCamerasFullAsync(string branchId)
    {
        using var con = Open();
        var sql = @"SELECT id AS Id, branch_id AS BranchId, gate_id AS GateId,
                           name AS Name, ip_address AS IpAddress, port AS Port,
                           username AS Username, password AS Password, type AS Type,
                           output_id AS OutputId, is_active AS IsActive,
                           source AS Source, synced AS Synced, updated_at AS UpdatedAt
                    FROM cameras_local
                    WHERE branch_id = @branchId
                    ORDER BY type, ip_address";
        var rows = await con.QueryAsync<CameraRecord>(sql, new { branchId });
        return rows.ToList();
    }

    public async Task UpsertCameraAsync(CameraRecord cam)
    {
        cam.UpdatedAt = DateTime.Now.ToString("o");
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO cameras_local
              (id, branch_id, gate_id, name, ip_address, port, username, password, type, output_id, is_active, source, synced, updated_at)
            VALUES
              (@Id, @BranchId, @GateId, @Name, @IpAddress, @Port, @Username, @Password, @Type, @OutputId, @IsActive, @Source, @Synced, @UpdatedAt)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              ip_address = excluded.ip_address,
              port = excluded.port,
              username = excluded.username,
              password = excluded.password,
              type = excluded.type,
              output_id = excluded.output_id,
              gate_id = excluded.gate_id,
              is_active = excluded.is_active,
              source = excluded.source,
              synced = excluded.synced,
              updated_at = excluded.updated_at;", cam);
    }

    public async Task DeleteCameraAsync(string id)
    {
        using var con = Open();
        // Hard delete: backend ile mutabakat için 'deleted' marker tutmuyoruz şimdilik.
        await con.ExecuteAsync("DELETE FROM cameras_local WHERE id = @id", new { id });
    }

    // ========== Lokal Kullanıcı (offline auth) ==========

    /// <summary>users_local satırı (branch_ids metin olarak) — LocalUser'a çevrilir.</summary>
    private sealed class UserRow
    {
        public string Id { get; set; } = "";
        public string Email { get; set; } = "";
        public string? Username { get; set; }
        public string Name { get; set; } = "";
        public string PasswordHash { get; set; } = "";
        public string Role { get; set; } = "OPERATOR";
        public string? BranchId { get; set; }
        public string? BranchIds { get; set; }
        public bool IsActive { get; set; }

        public LocalUser ToLocalUser() => new()
        {
            Id = Id, Email = Email, Username = Username, Name = Name, PasswordHash = PasswordHash,
            Role = Role, BranchId = BranchId, BranchIds = ParseBranchIds(BranchIds), IsActive = IsActive,
        };
    }

    private const string UserCols = @"id AS Id, email AS Email, username AS Username, name AS Name, password_hash AS PasswordHash,
                   role AS Role, branch_id AS BranchId, branch_ids AS BranchIds, is_active AS IsActive";

    /// <summary>users_local.branch_ids metnini (virgülle ayrılmış) listeye çevirir.</summary>
    public static List<string> ParseBranchIds(string? raw) =>
        string.IsNullOrWhiteSpace(raw)
            ? new List<string>()
            : raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                 .Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    private static string? JoinBranchIds(IEnumerable<string>? ids)
    {
        var list = (ids ?? Enumerable.Empty<string>())
            .Where(s => !string.IsNullOrWhiteSpace(s)).Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        return list.Count == 0 ? null : string.Join(",", list);
    }

    /// <summary>Kimlik = e-posta VEYA kullanıcı adı (ikisi de küçük harfe çevrilerek aranır).</summary>
    public async Task<LocalUser?> FindUserByIdentifierAsync(string identifier)
    {
        using var con = Open();
        var row = await con.QueryFirstOrDefaultAsync<UserRow>($@"
            SELECT {UserCols}
            FROM users_local WHERE (email = @id OR username = @id) AND is_active = 1",
            new { id = identifier.ToLowerInvariant().Trim() });
        return row?.ToLocalUser();
    }

    public async Task<List<LocalUser>> GetUsersAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync<UserRow>($"SELECT {UserCols} FROM users_local ORDER BY role, email");
        return rows.Select(r => r.ToLocalUser()).ToList();
    }

    public async Task UpsertUserAsync(LocalUser u, string source = "local")
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO users_local (id, email, username, name, password_hash, role, branch_id, branch_ids, is_active, source, synced, created_at, updated_at)
            VALUES (@Id, @Email, @Username, @Name, @PasswordHash, @Role, @BranchId, @BranchIds, @IsActive, @Source, 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                email = excluded.email, username = excluded.username, name = excluded.name, password_hash = excluded.password_hash,
                role = excluded.role, branch_id = excluded.branch_id, branch_ids = excluded.branch_ids, is_active = excluded.is_active,
                updated_at = excluded.updated_at, synced = 0;",
            new
            {
                u.Id, Email = u.Email.ToLowerInvariant().Trim(),
                Username = string.IsNullOrWhiteSpace(u.Username) ? null : u.Username.ToLowerInvariant().Trim(),
                u.Name, u.PasswordHash,
                u.Role, u.BranchId, BranchIds = JoinBranchIds(u.BranchIds),
                IsActive = u.IsActive ? 1 : 0, Source = source,
                Now = DateTime.Now.ToString("o"),
            });
    }

    public async Task DeleteUserAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE users_local SET is_active = 0, updated_at = @now WHERE id = @id",
            new { id, now = DateTime.Now.ToString("o") });
    }

    /// <summary>Backend'den çekilen kullanıcıları users_local'a yazar (offline login). EMAIL bazlı upsert:
    /// aynı e-posta varsa günceller (id korunur), yoksa ekler. password_hash = backend BCrypt hash'i —
    /// web'deki şifre değişiklikleri de böyle yansır. branch_ids = atanmış tüm şubeler. source='backend'.</summary>
    public async Task<int> UpsertUsersFromBackendAsync(IEnumerable<UserCacheDto> users)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        int n = 0;
        foreach (var u in users)
        {
            if (string.IsNullOrWhiteSpace(u.Email) || string.IsNullOrWhiteSpace(u.PasswordHash)) continue;
            // Eski backend yalnız branchId döner → tek elemanlı liste olarak sakla.
            var ids = u.BranchIds is { Count: > 0 } ? u.BranchIds
                    : (string.IsNullOrWhiteSpace(u.BranchId) ? new List<string>() : new List<string> { u.BranchId! });
            var branchIds = JoinBranchIds(ids);
            var firstBranch = string.IsNullOrWhiteSpace(u.BranchId) ? ParseBranchIds(branchIds).FirstOrDefault() : u.BranchId;
            await con.ExecuteAsync(@"
                INSERT INTO users_local (id, email, username, name, password_hash, role, branch_id, branch_ids, is_active, source, synced, created_at, updated_at)
                VALUES (@Id, @Email, @Username, @Name, @PasswordHash, @Role, @BranchId, @BranchIds, @IsActive, 'backend', 1, @Now, @Now)
                ON CONFLICT(email) DO UPDATE SET
                    username = excluded.username, name = excluded.name, password_hash = excluded.password_hash, role = excluded.role,
                    branch_id = excluded.branch_id, branch_ids = excluded.branch_ids, is_active = excluded.is_active,
                    source = 'backend', updated_at = excluded.updated_at;",
                new
                {
                    u.Id, Email = u.Email.ToLowerInvariant().Trim(),
                    Username = string.IsNullOrWhiteSpace(u.Username) ? null : u.Username.ToLowerInvariant().Trim(),
                    Name = u.Name ?? u.Email,
                    u.PasswordHash, Role = (u.Role ?? "OPERATOR").ToUpperInvariant(),
                    BranchId = firstBranch, BranchIds = branchIds,
                    IsActive = u.IsActive ? 1 : 0, Now = DateTime.Now.ToString("o"),
                }, tx);
            n++;
        }
        tx.Commit();
        return n;
    }

    /// <summary>
    /// Şube kullanıcı listesinde (/api/sync/users/{şube}) ARTIK OLMAYAN backend kaynaklı kullanıcılardan bu şubeyi düşürür —
    /// web'de şubeden çıkarılan kullanıcı bu PC'de offline login ile o şubeye girmeye devam edemesin. Etkilenen sayıyı döner.
    /// </summary>
    public async Task<int> RevokeBranchFromMissingUsersAsync(string branchId, IEnumerable<string> presentEmails)
    {
        if (string.IsNullOrEmpty(branchId)) return 0;
        var present = new HashSet<string>(presentEmails.Select(e => e.ToLowerInvariant().Trim()), StringComparer.OrdinalIgnoreCase);
        using var con = Open();
        var rows = await con.QueryAsync<UserRow>($"SELECT {UserCols} FROM users_local WHERE source = 'backend'");
        int n = 0;
        foreach (var r in rows)
        {
            if (present.Contains(r.Email)) continue;
            var ids = ParseBranchIds(r.BranchIds);
            if (ids.Count == 0 && !string.IsNullOrWhiteSpace(r.BranchId)) ids.Add(r.BranchId!);
            var idx = ids.FindIndex(i => i.Equals(branchId, StringComparison.OrdinalIgnoreCase));
            if (idx < 0) continue;
            ids.RemoveAt(idx);
            await con.ExecuteAsync(
                "UPDATE users_local SET branch_ids = @ids, branch_id = @first, updated_at = @now WHERE id = @id",
                new { ids = JoinBranchIds(ids), first = ids.FirstOrDefault(), now = DateTime.Now.ToString("o"), id = r.Id });
            n++;
        }
        return n;
    }

    /// <summary>İlk kurulumda users_local boşsa seed admin oluşturur.</summary>
    public async Task<bool> EnsureSeedAdminAsync(string email, string password, string name = "Yerel Admin")
    {
        using var con = Open();
        var count = await con.QueryFirstOrDefaultAsync<long>("SELECT COUNT(*) FROM users_local");
        if (count > 0) return false;

        var user = new LocalUser
        {
            Id = Guid.NewGuid().ToString(),
            Email = email,
            Name = name,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(password, workFactor: 11),
            Role = "ADMIN",
            BranchId = null,
            IsActive = true,
        };
        await UpsertUserAsync(user, source: "seed");
        _log.LogInformation("[LocalDb] Seed admin oluşturuldu: {email} ({id})", email, user.Id);
        return true;
    }

    // ========== Lokal Şube ==========

    public async Task<List<LocalBranch>> GetBranchesAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync<LocalBranch>(@"
            SELECT id AS Id, name AS Name, address AS Address, city AS City, district AS District,
                   capacity AS Capacity, is_active AS IsActive
            FROM branches_local WHERE is_active = 1 ORDER BY name");
        return rows.ToList();
    }

    public async Task UpsertBranchAsync(LocalBranch b, string source = "local")
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO branches_local (id, name, address, city, district, capacity, is_active, source, synced, created_at, updated_at)
            VALUES (@Id, @Name, @Address, @City, @District, @Capacity, @IsActive, @Source, 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, address = excluded.address, city = excluded.city,
                district = excluded.district, capacity = excluded.capacity, is_active = excluded.is_active,
                updated_at = excluded.updated_at, synced = 0;",
            new
            {
                b.Id, b.Name, b.Address, b.City, b.District, b.Capacity,
                IsActive = b.IsActive ? 1 : 0, Source = source,
                Now = DateTime.Now.ToString("o"),
            });
    }

    public async Task DeleteBranchAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE branches_local SET is_active = 0, updated_at = @now WHERE id = @id",
            new { id, now = DateTime.Now.ToString("o") });
    }
}
