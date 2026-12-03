using System.IO;
using Dapper;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Lokal SQLite — sadece offline kuyruğu ve master data cache için.
/// Online ana DB master kaynak; bu DB sadece internet kesik olduğunda kullanılır.
/// </summary>
public class LocalDb
{
    private readonly string _connectionString;
    private readonly ILogger<LocalDb> _log;

    public LocalDb(IConfiguration config, ILogger<LocalDb> log)
    {
        _log = log;
        var raw = config["Sync:DbPath"] ?? "%APPDATA%/ParkNetDesktop/local.db";
        var path = Environment.ExpandEnvironmentVariables(raw.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        _connectionString = $"Data Source={path};Pooling=True";
        Initialize();
    }

    private SqliteConnection Open() => new SqliteConnection(_connectionString);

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
                amount REAL,
                status TEXT NOT NULL,
                notes TEXT,
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_vlog_synced ON vehicle_logs(synced);
            CREATE INDEX IF NOT EXISTS idx_vlog_plate ON vehicle_logs(plate_number);

            CREATE TABLE IF NOT EXISTS payments (
                id TEXT PRIMARY KEY,
                vehicle_log_id TEXT NOT NULL,
                branch_id TEXT NOT NULL,
                gate_id TEXT,
                amount REAL NOT NULL,
                payment_method TEXT NOT NULL,
                status TEXT NOT NULL,
                card_number TEXT,
                transaction_number TEXT,
                paid_at TEXT NOT NULL,
                synced INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_pay_synced ON payments(synced);

            CREATE TABLE IF NOT EXISTS subscribers_cache (
                plate_number TEXT PRIMARY KEY,
                name TEXT,
                valid_until TEXT,
                valid_from TEXT,
                cached_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS free_plates_cache (
                plate_number TEXT PRIMARY KEY,
                reason TEXT,
                description TEXT,
                exemption_label TEXT,
                cached_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS blacklist_cache (
                plate_number TEXT PRIMARY KEY,
                reason TEXT,
                notes TEXT,
                cached_at TEXT NOT NULL
            );

            -- Şube konfigürasyonu cache (master pull). payment_enabled=0 → giriş/çıkışta sadece bariyer.
            CREATE TABLE IF NOT EXISTS branch_config (
                branch_id TEXT PRIMARY KEY,
                payment_enabled INTEGER NOT NULL DEFAULT 1,
                invoice_enabled INTEGER NOT NULL DEFAULT 0,
                vat_rate INTEGER NOT NULL DEFAULT 20,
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

            CREATE TABLE IF NOT EXISTS tariff_cache (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                cached_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS exemption_types_cache (
                code TEXT PRIMARY KEY,
                label TEXT,
                free_minutes INTEGER DEFAULT 0,
                cached_at TEXT NOT NULL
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
                role TEXT NOT NULL,        -- ADMIN | MANAGER | OPERATOR | VEZNE | YIKAMA | MUHASEBE
                branch_id TEXT,            -- null = tüm şubelere erişim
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

            -- Operatörce yönetilen aboneler (subscribers_cache backend'in salt-okunur aynası;
            -- bu tablo lokal CRUD içindir, synced=0 olanlar backend'e push edilir).
            CREATE TABLE IF NOT EXISTS subscribers_local (
                id TEXT PRIMARY KEY,
                plate_number TEXT NOT NULL,
                name TEXT,
                phone TEXT,
                valid_until TEXT,
                is_staff INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                source TEXT,
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            -- Abonelik tarifeleri cache (master pull) — operatör offline plan seçimi için.
            CREATE TABLE IF NOT EXISTS subscription_tariffs_cache (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                type TEXT NOT NULL,            -- DAILY | WEEKLY | MONTHLY | YEARLY
                price REAL NOT NULL,
                unit TEXT,
                vehicle_type TEXT,            -- null = tüm tipler
                cached_at TEXT NOT NULL
            );

            -- Abone finansal işlemleri (yeni/yenileme/tarife değişikliği + POS ödemesi). Local-first kuyruk:
            -- synced=0 olanlar anında push edilir, başarısızsa 23:00 toplu push süpürür. transaction_id = POS slip (idempotency).
            CREATE TABLE IF NOT EXISTS subscription_events_local (
                id TEXT PRIMARY KEY,
                subscriber_id TEXT NOT NULL,
                plate_number TEXT NOT NULL,
                branch_id TEXT NOT NULL,
                kind TEXT NOT NULL,           -- NEW | RENEW | TARIFF_CHANGE
                tariff_id TEXT,
                tariff_name TEXT,
                amount REAL NOT NULL,
                payment_method TEXT NOT NULL,
                transaction_id TEXT,
                card_last4 TEXT,
                paid_at TEXT NOT NULL,
                start_date TEXT,
                new_valid_until TEXT,
                synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_subev_synced ON subscription_events_local(synced);
        ");

        // Mevcut DB'ye gate_id sütunu yoksa ekle (in-place migration)
        TryAddColumn(con, "vehicle_logs", "gate_id", "TEXT");
        TryAddColumn(con, "payments", "gate_id", "TEXT");
        // Lokal foto path'leri (ANPR snapshot ile kaydedilir)
        TryAddColumn(con, "vehicle_logs", "entry_image_path", "TEXT");
        TryAddColumn(con, "vehicle_logs", "exit_image_path", "TEXT");
        // Fotoğraf merkeze gönderildi mi (0=hayır → backfill gönderir). Eski kayıtlarda 0 → geriye dönük yüklenir.
        TryAddColumn(con, "vehicle_logs", "image_synced", "INTEGER DEFAULT 0");
        // Lokal-first istisna alanları
        TryAddColumn(con, "vehicle_logs", "exemption_type", "TEXT");
        TryAddColumn(con, "vehicle_logs", "exemption_note", "TEXT");
        // Abone başlangıç tarihi (cache) — backend sync ile dolar; eski DB'lerde sonradan eklenir
        TryAddColumn(con, "subscribers_cache", "valid_from", "TEXT");
        // Ücretsiz plaka açıklama + muafiyet tipi (cache) — bilgi modalı için; eski DB'lerde sonradan eklenir
        TryAddColumn(con, "free_plates_cache", "description", "TEXT");
        TryAddColumn(con, "free_plates_cache", "exemption_label", "TEXT");
        // Abone tarife/araç/fatura alanları (POS tahsilatlı abonelik) — eski DB'lere sonradan eklenir
        TryAddColumn(con, "subscribers_local", "start_date", "TEXT");
        TryAddColumn(con, "subscribers_local", "tariff_id", "TEXT");
        TryAddColumn(con, "subscribers_local", "tariff_name", "TEXT");
        TryAddColumn(con, "subscribers_local", "tariff_type", "TEXT");
        TryAddColumn(con, "subscribers_local", "vehicle_type", "TEXT DEFAULT 'BINEK'");
        TryAddColumn(con, "subscribers_local", "invoice_type", "TEXT DEFAULT 'BIREYSEL'");
        TryAddColumn(con, "subscribers_local", "tc_no", "TEXT");
        TryAddColumn(con, "subscribers_local", "company_name", "TEXT");
        TryAddColumn(con, "subscribers_local", "tax_no", "TEXT");
        TryAddColumn(con, "subscribers_local", "tax_office", "TEXT");
        TryAddColumn(con, "subscribers_local", "company_address", "TEXT");
        // Kullanıcı adı ile giriş — eski DB'lere sonradan eklenir
        TryAddColumn(con, "users_local", "username", "TEXT");
        con.Execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users_local(username) WHERE username IS NOT NULL;");

        _log.LogInformation("[LocalDb] SQLite hazır: {cs}", _connectionString);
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

    public async Task SaveVehicleLogAsync(VehicleLog log)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO vehicle_logs (id, branch_id, gate_id, plate_number, original_plate_number, entry_time, exit_time, duration, amount, status, notes, entry_image_path, exit_image_path, exemption_type, exemption_note, synced, created_at, updated_at)
            VALUES (@Id, @BranchId, @GateId, @PlateNumber, @OriginalPlateNumber, @EntryTime, @ExitTime, @Duration, @Amount, @Status, @Notes, @EntryImagePath, @ExitImagePath, @ExemptionType, @ExemptionNote, @Synced, @CreatedAt, @UpdatedAt)
            ON CONFLICT(id) DO UPDATE SET
                exit_time=excluded.exit_time, duration=excluded.duration, amount=excluded.amount,
                status=excluded.status, notes=excluded.notes,
                entry_image_path=COALESCE(excluded.entry_image_path, vehicle_logs.entry_image_path),
                exit_image_path=COALESCE(excluded.exit_image_path, vehicle_logs.exit_image_path),
                exemption_type=COALESCE(excluded.exemption_type, vehicle_logs.exemption_type),
                exemption_note=COALESCE(excluded.exemption_note, vehicle_logs.exemption_note),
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

    public async Task<List<VehicleLog>> GetUnsyncedVehicleLogsAsync()
    {
        using var con = Open();
        // Açık alias: Dapper underscore eşlemesi kapalı; SELECT * çok-kelimeli kolonları (plate_number vb.) map etmez.
        var rows = await con.QueryAsync<VehicleLog>(@"
            SELECT id AS Id, branch_id AS BranchId, gate_id AS GateId, plate_number AS PlateNumber,
                   original_plate_number AS OriginalPlateNumber, entry_time AS EntryTime, exit_time AS ExitTime,
                   duration AS Duration, amount AS Amount, status AS Status, notes AS Notes,
                   entry_image_path AS EntryImagePath, exit_image_path AS ExitImagePath,
                   exemption_type AS ExemptionType, exemption_note AS ExemptionNote,
                   synced AS Synced, created_at AS CreatedAt, updated_at AS UpdatedAt
            FROM vehicle_logs WHERE synced = 0 ORDER BY created_at");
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
        var rows = await con.QueryAsync<VehicleLog>(@"
            SELECT id AS Id, branch_id AS BranchId, gate_id AS GateId, plate_number AS PlateNumber,
                   original_plate_number AS OriginalPlateNumber, entry_time AS EntryTime, exit_time AS ExitTime,
                   duration AS Duration, amount AS Amount, status AS Status, notes AS Notes,
                   entry_image_path AS EntryImagePath, exit_image_path AS ExitImagePath,
                   exemption_type AS ExemptionType, exemption_note AS ExemptionNote,
                   synced AS Synced, created_at AS CreatedAt, updated_at AS UpdatedAt
            FROM vehicle_logs
            WHERE synced = 1 AND COALESCE(image_synced, 0) = 0
              AND (entry_image_path IS NOT NULL OR exit_image_path IS NOT NULL)
            ORDER BY created_at DESC
            LIMIT @limit", new { limit });
        return rows.ToList();
    }

    /// <summary>Lokal vehicle_log siler (geriye dönük çıkışta POS iptalinde sentetik kaydı temizler).</summary>
    public async Task DeleteVehicleLogAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("DELETE FROM vehicle_logs WHERE id = @id", new { id });
    }

    // ========== Payment ==========

    public async Task SavePaymentAsync(Payment p)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO payments (id, vehicle_log_id, branch_id, gate_id, amount, payment_method, status, card_number, transaction_number, paid_at, synced)
            VALUES (@Id, @VehicleLogId, @BranchId, @GateId, @Amount, @PaymentMethod, @Status, @CardNumber, @TransactionNumber, @PaidAt, @Synced)
            ON CONFLICT(id) DO NOTHING;", p);
    }

    public async Task<List<Payment>> GetUnsyncedPaymentsAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync<Payment>("SELECT * FROM payments WHERE synced = 0 ORDER BY paid_at");
        return rows.ToList();
    }

    /// <summary>Bir vehicleLog'a ait ödeme(ler)i synced işaretler. Ödeme verisi çıkış transaction'ına
    /// gömülü gittiğinden, log push edilince ödeme de gönderilmiş sayılır (yoksa sonsuza dek kuyrukta kalır).</summary>
    public async Task MarkPaymentSyncedByLogAsync(string vehicleLogId)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE payments SET synced = 1 WHERE vehicle_log_id = @vehicleLogId", new { vehicleLogId });
    }

    /// <summary>Log'u zaten synced=1 olmuş ama synced=0 kalmış ödemeleri uzlaştırır (eski sürümde ödeme
    /// işaretlenmiyordu → kuyrukta birikiyordu). Log gönderildiyse ödeme verisi de gitmiştir. Etkilenen satır sayısı döner.</summary>
    public async Task<int> ReconcileSyncedPaymentsAsync()
    {
        using var con = Open();
        return await con.ExecuteAsync(@"
            UPDATE payments SET synced = 1
            WHERE synced = 0
              AND vehicle_log_id IN (SELECT id FROM vehicle_logs WHERE synced = 1)");
    }

    // ========== Cache ==========

    public async Task UpsertSubscribersAsync(IEnumerable<SubscriberDto> list)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM subscribers_cache;", transaction: tx);
        foreach (var s in list)
        {
            await con.ExecuteAsync(@"
                INSERT INTO subscribers_cache (plate_number, name, valid_until, valid_from, cached_at)
                VALUES (@PlateNumber, @Name, @ValidUntil, @ValidFrom, @Now);",
                new { s.PlateNumber, s.Name, ValidUntil = s.ValidUntil.ToString("o"),
                      ValidFrom = s.ValidFrom?.ToString("o"), Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    public async Task<bool> IsSubscriberAsync(string plate)
    {
        using var con = Open();
        var row = await con.QueryFirstOrDefaultAsync<string>("SELECT valid_until FROM subscribers_cache WHERE plate_number = @plate", new { plate });
        if (row is null) return false;
        return DateTime.TryParse(row, out var until) && until >= DateTime.UtcNow;
    }

    /// <summary>
    /// Plaka için abone bilgisi — giriş/çıkış bilgi modalı için. Önce operatör-yönetilen
    /// (subscribers_local), sonra cache'e bakar (plaka boşluk/case normalize edilir).
    /// isSubscriber = kayıt var VE süresi geçerli (valid_until boş ya da gelecekte); name = abone adı.
    /// </summary>
    public async Task<(bool isSubscriber, string? name)> GetSubscriberInfoAsync(string plate)
    {
        var norm = (plate ?? "").Replace(" ", "").ToUpperInvariant();
        if (norm.Length == 0) return (false, null);
        using var con = Open();

        static bool Active(string? validUntil)
            => !DateTime.TryParse(validUntil, out var vu) || vu >= DateTime.UtcNow;

        var local = await con.QueryFirstOrDefaultAsync(
            "SELECT name, valid_until FROM subscribers_local WHERE is_active=1 AND REPLACE(UPPER(plate_number),' ','')=@norm LIMIT 1",
            new { norm });
        if (local is not null)
        {
            string? vu = local.valid_until as string;
            string? name = local.name as string;
            return (Active(vu), name);
        }

        var cache = await con.QueryFirstOrDefaultAsync(
            "SELECT name, valid_until FROM subscribers_cache WHERE REPLACE(UPPER(plate_number),' ','')=@norm LIMIT 1",
            new { norm });
        if (cache is not null)
        {
            string? vu = cache.valid_until as string;
            string? name = cache.name as string;
            return (Active(vu), name);
        }

        return (false, null);
    }

    /// <summary>
    /// Giriş/çıkış bilgi modalı için plaka kategorisi: önce abone, sonra ücretsiz plaka.
    /// Abone → (Subscriber, ad); ücretsiz plaka → (FreePlate, açıklama/reason); değilse (None, null).
    /// </summary>
    public async Task<(PlateKind kind, string? label, string? detail)> GetPlateInfoAsync(string plate)
    {
        var (isSub, name) = await GetSubscriberInfoAsync(plate);
        if (isSub) return (PlateKind.Subscriber, name, null);

        var norm = (plate ?? "").Replace(" ", "").ToUpperInvariant();
        if (norm.Length == 0) return (PlateKind.None, null, null);

        using var con = Open();
        // Ücretsiz plaka: muafiyet tipi (Gazi/Şehit Yakını/Engelli) + açıklama. Bilgi modalı için.
        var fp = await con.QueryFirstOrDefaultAsync(
            "SELECT exemption_label, description FROM free_plates_cache WHERE REPLACE(UPPER(plate_number),' ','')=@norm LIMIT 1",
            new { norm });
        if (fp is not null)
        {
            string? exemption = fp.exemption_label as string;   // muafiyet tipi (label)
            string? desc = fp.description as string;            // açıklama
            return (PlateKind.FreePlate, exemption, desc);
        }

        return (PlateKind.None, null, null);
    }

    /// <summary>Cache'lenmiş tüm aboneler — lokal-first abone listesi (JWT gerekmez; sync ile x-api-key'den dolar).</summary>
    public async Task<List<SubscriberFull>> GetCachedSubscribersAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT plate_number, name, valid_until, valid_from FROM subscribers_cache ORDER BY plate_number");
        var list = new List<SubscriberFull>();
        foreach (var r in rows)
        {
            string plate = (string)r.plate_number;
            string name = (r.name as string) ?? "";
            DateTime? end = DateTime.TryParse(r.valid_until as string, out var d) ? d : null;
            DateTime? start = DateTime.TryParse(r.valid_from as string, out var sd) ? sd : null;
            var status = (end is null || end >= DateTime.UtcNow) ? "ACTIVE" : "EXPIRED";
            list.Add(new SubscriberFull("", plate, name, null, status, start, end, null, false));
        }
        return list;
    }

    // ---- Lokal abone yönetimi (subscribers_local — operatör CRUD, sync ile push) ----

    private const string LocalSubCols =
        "id, plate_number, name, phone, valid_until, start_date, is_staff, is_active, " +
        "tariff_id, tariff_name, tariff_type, vehicle_type, invoice_type, tc_no, company_name, tax_no, tax_office, company_address";

    public async Task<List<SubscriberLocal>> GetLocalSubscribersAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync($"SELECT {LocalSubCols} FROM subscribers_local WHERE is_active=1 ORDER BY plate_number");
        return MapLocalSubs(rows);
    }

    public async Task<List<SubscriberLocal>> GetUnsyncedLocalSubscribersAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync($"SELECT {LocalSubCols} FROM subscribers_local WHERE synced=0");
        return MapLocalSubs(rows);
    }

    private static List<SubscriberLocal> MapLocalSubs(IEnumerable<dynamic> rows)
    {
        static string? S(object? v) => v as string;
        var list = new List<SubscriberLocal>();
        foreach (var r in rows)
        {
            var d = (IDictionary<string, object>)r;
            list.Add(new SubscriberLocal
            {
                Id = (string)d["id"],
                PlateNumber = (string)d["plate_number"],
                Name = S(d["name"]) ?? "",
                Phone = S(d["phone"]),
                ValidUntil = DateTime.TryParse(S(d["valid_until"]), out var vu) ? vu : null,
                StartDate = DateTime.TryParse(S(d["start_date"]), out var sd) ? sd : null,
                IsStaff = Convert.ToInt64(d["is_staff"]) == 1,
                IsActive = Convert.ToInt64(d["is_active"]) == 1,
                TariffId = S(d["tariff_id"]),
                TariffName = S(d["tariff_name"]),
                TariffType = S(d["tariff_type"]),
                VehicleType = S(d["vehicle_type"]) ?? "BINEK",
                InvoiceType = S(d["invoice_type"]) ?? "BIREYSEL",
                TcNo = S(d["tc_no"]),
                CompanyName = S(d["company_name"]),
                TaxNo = S(d["tax_no"]),
                TaxOffice = S(d["tax_office"]),
                CompanyAddress = S(d["company_address"]),
            });
        }
        return list;
    }

    public async Task UpsertLocalSubscriberAsync(SubscriberLocal s)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO subscribers_local (id, plate_number, name, phone, valid_until, start_date, is_staff, is_active,
                tariff_id, tariff_name, tariff_type, vehicle_type, invoice_type, tc_no, company_name, tax_no, tax_office, company_address,
                source, synced, created_at, updated_at)
            VALUES (@Id, @PlateNumber, @Name, @Phone, @ValidUntil, @StartDate, @IsStaff, 1,
                @TariffId, @TariffName, @TariffType, @VehicleType, @InvoiceType, @TcNo, @CompanyName, @TaxNo, @TaxOffice, @CompanyAddress,
                'local', 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                plate_number=excluded.plate_number, name=excluded.name, phone=excluded.phone,
                valid_until=excluded.valid_until, start_date=excluded.start_date, is_staff=excluded.is_staff, is_active=1,
                tariff_id=excluded.tariff_id, tariff_name=excluded.tariff_name, tariff_type=excluded.tariff_type,
                vehicle_type=excluded.vehicle_type, invoice_type=excluded.invoice_type, tc_no=excluded.tc_no,
                company_name=excluded.company_name, tax_no=excluded.tax_no, tax_office=excluded.tax_office,
                company_address=excluded.company_address,
                synced=0, updated_at=excluded.updated_at;",
            new
            {
                s.Id,
                PlateNumber = s.PlateNumber.Replace(" ", "").ToUpperInvariant(),
                s.Name,
                s.Phone,
                ValidUntil = s.ValidUntil?.ToString("o"),
                StartDate = s.StartDate?.ToString("o"),
                IsStaff = s.IsStaff ? 1 : 0,
                s.TariffId,
                s.TariffName,
                s.TariffType,
                s.VehicleType,
                s.InvoiceType,
                s.TcNo,
                s.CompanyName,
                s.TaxNo,
                s.TaxOffice,
                s.CompanyAddress,
                Now = DateTime.Now.ToString("o"),
            });
    }

    public async Task DeleteLocalSubscriberAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE subscribers_local SET is_active=0, synced=0, updated_at=@now WHERE id=@id",
            new { id, now = DateTime.Now.ToString("o") });
    }

    public async Task MarkLocalSubscriberSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE subscribers_local SET synced=1 WHERE id=@id", new { id });
    }

    // ---- Abonelik tarifeleri cache (master pull — offline plan seçimi) ----

    public async Task UpsertSubscriptionTariffsAsync(IEnumerable<SubscriptionTariff> list)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM subscription_tariffs_cache;", transaction: tx);
        foreach (var t in list)
        {
            await con.ExecuteAsync(@"
                INSERT INTO subscription_tariffs_cache (id, name, type, price, unit, vehicle_type, cached_at)
                VALUES (@Id, @Name, @Type, @Price, @Unit, @VehicleType, @Now);",
                new { t.Id, t.Name, t.Type, Price = (double)t.Price, t.Unit, t.VehicleType, Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    public async Task<List<SubscriptionTariff>> GetSubscriptionTariffsAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT id, name, type, price, unit, vehicle_type FROM subscription_tariffs_cache ORDER BY price");
        var list = new List<SubscriptionTariff>();
        foreach (var r in rows)
        {
            var d = (IDictionary<string, object>)r;
            static string? S(object? v) => v as string;
            list.Add(new SubscriptionTariff(
                (string)d["id"],
                S(d["name"]) ?? "",
                S(d["type"]) ?? "MONTHLY",
                Convert.ToDecimal(d["price"]),
                S(d["unit"]),
                S(d["vehicle_type"])));
        }
        return list;
    }

    // ---- Abone finansal işlemleri (subscription_events_local — local-first kuyruk, anında + 23:00 push) ----

    public async Task SaveSubscriptionEventAsync(SubscriptionEventLocal e)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO subscription_events_local (id, subscriber_id, plate_number, branch_id, kind, tariff_id, tariff_name,
                amount, payment_method, transaction_id, card_last4, paid_at, start_date, new_valid_until, synced, created_at)
            VALUES (@Id, @SubscriberId, @PlateNumber, @BranchId, @Kind, @TariffId, @TariffName,
                @Amount, @PaymentMethod, @TransactionId, @CardLast4, @PaidAt, @StartDate, @NewValidUntil, 0, @Now)
            ON CONFLICT(id) DO NOTHING;",
            new
            {
                e.Id, e.SubscriberId,
                PlateNumber = e.PlateNumber.Replace(" ", "").ToUpperInvariant(),
                e.BranchId, e.Kind, e.TariffId, e.TariffName,
                Amount = (double)e.Amount, e.PaymentMethod, e.TransactionId, e.CardLast4,
                PaidAt = e.PaidAt.ToString("o"),
                StartDate = e.StartDate?.ToString("o"),
                NewValidUntil = e.NewValidUntil?.ToString("o"),
                Now = DateTime.Now.ToString("o"),
            });
    }

    /// <summary>
    /// POS tahsilatlı abone işlemini ATOMİK yazar: finansal event (para kanıtı) + abone state TEK transaction'da.
    /// Para alındıktan sonra "abone güncellendi ama ödeme kaydı kayboldu" yarı-durumunu önler — ikisi de yazılır ya da
    /// hiçbiri (çağıran exception'da operatöre slip'i bildirir). Event ÖNCE yazılır. busy_timeout ile eşzamanlı sync çakışmasına dayanır.
    /// </summary>
    public async Task SaveSubscriptionPaidAsync(SubscriberLocal s, SubscriptionEventLocal e)
    {
        using var con = Open();
        con.Open();
        await con.ExecuteAsync("PRAGMA busy_timeout=5000;");
        using var tx = con.BeginTransaction();

        await con.ExecuteAsync(@"
            INSERT INTO subscription_events_local (id, subscriber_id, plate_number, branch_id, kind, tariff_id, tariff_name,
                amount, payment_method, transaction_id, card_last4, paid_at, start_date, new_valid_until, synced, created_at)
            VALUES (@Id, @SubscriberId, @PlateNumber, @BranchId, @Kind, @TariffId, @TariffName,
                @Amount, @PaymentMethod, @TransactionId, @CardLast4, @PaidAt, @StartDate, @NewValidUntil, 0, @Now)
            ON CONFLICT(id) DO NOTHING;",
            new
            {
                e.Id, e.SubscriberId,
                PlateNumber = e.PlateNumber.Replace(" ", "").ToUpperInvariant(),
                e.BranchId, e.Kind, e.TariffId, e.TariffName,
                Amount = (double)e.Amount, e.PaymentMethod, e.TransactionId, e.CardLast4,
                PaidAt = e.PaidAt.ToString("o"),
                StartDate = e.StartDate?.ToString("o"),
                NewValidUntil = e.NewValidUntil?.ToString("o"),
                Now = DateTime.Now.ToString("o"),
            }, transaction: tx);

        await con.ExecuteAsync(@"
            INSERT INTO subscribers_local (id, plate_number, name, phone, valid_until, start_date, is_staff, is_active,
                tariff_id, tariff_name, tariff_type, vehicle_type, invoice_type, tc_no, company_name, tax_no, tax_office, company_address,
                source, synced, created_at, updated_at)
            VALUES (@Id, @PlateNumber, @Name, @Phone, @ValidUntil, @StartDate, @IsStaff, 1,
                @TariffId, @TariffName, @TariffType, @VehicleType, @InvoiceType, @TcNo, @CompanyName, @TaxNo, @TaxOffice, @CompanyAddress,
                'local', 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                plate_number=excluded.plate_number, name=excluded.name, phone=excluded.phone,
                valid_until=excluded.valid_until, start_date=excluded.start_date, is_staff=excluded.is_staff, is_active=1,
                tariff_id=excluded.tariff_id, tariff_name=excluded.tariff_name, tariff_type=excluded.tariff_type,
                vehicle_type=excluded.vehicle_type, invoice_type=excluded.invoice_type, tc_no=excluded.tc_no,
                company_name=excluded.company_name, tax_no=excluded.tax_no, tax_office=excluded.tax_office,
                company_address=excluded.company_address,
                synced=0, updated_at=excluded.updated_at;",
            new
            {
                s.Id,
                PlateNumber = s.PlateNumber.Replace(" ", "").ToUpperInvariant(),
                s.Name, s.Phone,
                ValidUntil = s.ValidUntil?.ToString("o"),
                StartDate = s.StartDate?.ToString("o"),
                IsStaff = s.IsStaff ? 1 : 0,
                s.TariffId, s.TariffName, s.TariffType, s.VehicleType, s.InvoiceType,
                s.TcNo, s.CompanyName, s.TaxNo, s.TaxOffice, s.CompanyAddress,
                Now = DateTime.Now.ToString("o"),
            }, transaction: tx);

        tx.Commit();
    }

    public async Task<List<SubscriptionEventLocal>> GetUnsyncedSubscriptionEventsAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync(@"
            SELECT id, subscriber_id, plate_number, branch_id, kind, tariff_id, tariff_name,
                   amount, payment_method, transaction_id, card_last4, paid_at, start_date, new_valid_until
            FROM subscription_events_local WHERE synced=0 ORDER BY created_at");
        var list = new List<SubscriptionEventLocal>();
        foreach (var r in rows)
        {
            var d = (IDictionary<string, object>)r;
            static string? S(object? v) => v as string;
            list.Add(new SubscriptionEventLocal
            {
                Id = (string)d["id"],
                SubscriberId = S(d["subscriber_id"]) ?? "",
                PlateNumber = (string)d["plate_number"],
                BranchId = S(d["branch_id"]) ?? "",
                Kind = S(d["kind"]) ?? "NEW",
                TariffId = S(d["tariff_id"]),
                TariffName = S(d["tariff_name"]),
                Amount = Convert.ToDecimal(d["amount"]),
                PaymentMethod = S(d["payment_method"]) ?? "TEMASSIZ_KART",
                TransactionId = S(d["transaction_id"]),
                CardLast4 = S(d["card_last4"]),
                PaidAt = DateTime.TryParse(S(d["paid_at"]), out var pa) ? pa : DateTime.Now,
                StartDate = DateTime.TryParse(S(d["start_date"]), out var sd) ? sd : null,
                NewValidUntil = DateTime.TryParse(S(d["new_valid_until"]), out var nv) ? nv : null,
            });
        }
        return list;
    }

    public async Task MarkSubscriptionEventSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE subscription_events_local SET synced=1 WHERE id=@id", new { id });
    }

    // ========== FreePlates Cache ==========

    public async Task UpsertFreePlatesAsync(IEnumerable<FreePlateDto> list)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM free_plates_cache;", transaction: tx);
        foreach (var f in list)
        {
            await con.ExecuteAsync(@"
                INSERT INTO free_plates_cache (plate_number, reason, description, exemption_label, cached_at)
                VALUES (@PlateNumber, @Reason, @Description, @ExemptionLabel, @Now);",
                new { f.PlateNumber, f.Reason, f.Description, f.ExemptionLabel, Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    public async Task<bool> IsFreePlateAsync(string plate)
    {
        using var con = Open();
        var row = await con.QueryFirstOrDefaultAsync<long>("SELECT COUNT(*) FROM free_plates_cache WHERE plate_number = @plate", new { plate });
        return row > 0;
    }

    /// <summary>Cache'lenmiş tüm ücretsiz plakalar — lokal-first liste (JWT gerekmez; sync ile x-api-key'den dolu).</summary>
    public async Task<List<FreePlateFull>> GetCachedFreePlatesAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT plate_number, reason, description FROM free_plates_cache ORDER BY plate_number");
        var list = new List<FreePlateFull>();
        foreach (var r in rows)
        {
            string plate = (string)r.plate_number;
            string? reason = r.reason as string;
            string? desc = r.description as string;
            list.Add(new FreePlateFull("", plate, "", desc, reason, "", true));
        }
        return list;
    }

    // ========== Blacklist (Kara Liste) Cache ==========

    public async Task UpsertBlacklistAsync(IEnumerable<BlacklistDto> list)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM blacklist_cache;", transaction: tx);
        foreach (var b in list)
        {
            var plate = (b.PlateNumber ?? "").Replace(" ", "").ToUpperInvariant();
            if (plate.Length == 0) continue;
            await con.ExecuteAsync(@"
                INSERT OR REPLACE INTO blacklist_cache (plate_number, reason, notes, cached_at)
                VALUES (@plate, @Reason, @Notes, @Now);",
                new { plate, b.Reason, b.Notes, Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    /// <summary>
    /// Plaka kara listede mi? Değilse null, ise (Reason, Notes) döner.
    /// Lokal kayıt (operatör) önceliklidir: aktif lokal → eşleşme; pasif lokal (silinmiş) → null (cache'i bastırır).
    /// Lokal yoksa backend cache'e bakılır.
    /// </summary>
    public async Task<BlacklistMatch?> IsBlacklistedAsync(string plate)
    {
        var norm = (plate ?? "").Replace(" ", "").ToUpperInvariant();
        if (norm.Length == 0) return null;
        using var con = Open();

        var local = await con.QueryFirstOrDefaultAsync(
            "SELECT reason AS Reason, notes AS Notes, is_active AS IsActive FROM blacklist_local WHERE REPLACE(UPPER(plate_number),' ','') = @norm",
            new { norm });
        if (local is not null)
        {
            if (Convert.ToInt64(local.IsActive) != 1) return null; // operatör çıkarmış → kara listede değil
            string? lr = local.Reason as string;
            string? ln = local.Notes as string;
            return new BlacklistMatch(string.IsNullOrWhiteSpace(lr) ? "Kara liste" : lr!, ln);
        }

        var row = await con.QueryFirstOrDefaultAsync(
            "SELECT reason AS Reason, notes AS Notes FROM blacklist_cache WHERE plate_number = @norm",
            new { norm });
        if (row is null) return null;
        string? reason = row.Reason as string;
        string? notes = row.Notes as string;
        return new BlacklistMatch(string.IsNullOrWhiteSpace(reason) ? "Kara liste" : reason!, notes);
    }

    // ---- Lokal kara liste yönetimi (blacklist_local — operatör CRUD, sync ile push) ----

    public async Task<List<BlacklistLocal>> GetAllLocalBlacklistAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT id, plate_number, reason, notes, is_active FROM blacklist_local ORDER BY plate_number");
        return MapLocalBlacklist(rows);
    }

    public async Task<List<BlacklistLocal>> GetUnsyncedLocalBlacklistAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT id, plate_number, reason, notes, is_active FROM blacklist_local WHERE synced=0");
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

    public async Task UpsertLocalBlacklistAsync(BlacklistLocal b)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO blacklist_local (id, plate_number, reason, notes, is_active, source, synced, created_at, updated_at)
            VALUES (@Id, @PlateNumber, @Reason, @Notes, 1, 'local', 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                plate_number=excluded.plate_number, reason=excluded.reason, notes=excluded.notes,
                is_active=1, synced=0, updated_at=excluded.updated_at;",
            new
            {
                b.Id,
                PlateNumber = b.PlateNumber.Replace(" ", "").ToUpperInvariant(),
                b.Reason,
                b.Notes,
                Now = DateTime.Now.ToString("o"),
            });
    }

    /// <summary>Lokal kaydı pasifleştir (soft delete) — sync ile backend'de de iptal edilir.</summary>
    public async Task DeleteLocalBlacklistAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE blacklist_local SET is_active=0, synced=0, updated_at=@now WHERE id=@id",
            new { id, now = DateTime.Now.ToString("o") });
    }

    /// <summary>Backend (cache) kaydını plaka üzerinden çıkar: pasif lokal tombstone oluştur/güncelle (cache'i bastırır + push'ta iptal).</summary>
    public async Task SoftDeleteBlacklistByPlateAsync(string plate, string? reason, string? notes)
    {
        var norm = (plate ?? "").Replace(" ", "").ToUpperInvariant();
        if (norm.Length == 0) return;
        using var con = Open();
        var now = DateTime.Now.ToString("o");
        var affected = await con.ExecuteAsync(
            "UPDATE blacklist_local SET is_active=0, synced=0, updated_at=@now WHERE REPLACE(UPPER(plate_number),' ','')=@norm",
            new { norm, now });
        if (affected == 0)
        {
            await con.ExecuteAsync(@"
                INSERT INTO blacklist_local (id, plate_number, reason, notes, is_active, source, synced, created_at, updated_at)
                VALUES (@id, @norm, @reason, @notes, 0, 'edited', 0, @now, @now)",
                new { id = Guid.NewGuid().ToString(), norm, reason, notes, now });
        }
    }

    public async Task MarkLocalBlacklistSyncedAsync(string id)
    {
        using var con = Open();
        await con.ExecuteAsync("UPDATE blacklist_local SET synced=1 WHERE id=@id", new { id });
    }

    /// <summary>Cache'lenmiş tüm kara liste plakaları — lokal-first liste (JWT gerekmez; sync ile x-api-key'den dolu).</summary>
    public async Task<List<BlacklistDto>> GetCachedBlacklistAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync("SELECT plate_number, reason, notes FROM blacklist_cache ORDER BY plate_number");
        var list = new List<BlacklistDto>();
        foreach (var r in rows)
            list.Add(new BlacklistDto((string)r.plate_number, r.reason as string, r.notes as string));
        return list;
    }

    /// <summary>
    /// Aynı plaka için ödenmemiş geçmiş borçlar (status PAYMENT_PENDING, amount > 0) — kara liste çıkışında toplanır.
    /// Backend semantiğiyle aynı (controlCenter blacklist-exit-charge).
    /// </summary>
    public async Task<List<PastDebt>> GetPaymentPendingDebtsForPlateAsync(string branchId, string plate, string? excludeLogId = null)
    {
        var norm = (plate ?? "").Replace(" ", "").ToUpperInvariant();
        using var con = Open();
        var sql = @"SELECT id AS Id, amount AS Amount, entry_time AS EntryTime, exit_time AS ExitTime, duration AS Duration
                    FROM vehicle_logs
                    WHERE branch_id = @branchId AND status = 'PAYMENT_PENDING'
                      AND REPLACE(UPPER(plate_number), ' ', '') = @norm
                      AND (@exclude IS NULL OR id <> @exclude)
                      AND amount IS NOT NULL AND amount > 0
                    ORDER BY entry_time DESC";
        var rows = await con.QueryAsync<PastDebt>(sql, new { branchId, norm, exclude = excludeLogId });
        return rows.ToList();
    }

    // ========== Tariff Cache ==========

    public async Task UpsertTariffAsync(TariffDto tariff)
    {
        var json = System.Text.Json.JsonSerializer.Serialize(tariff);
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO tariff_cache (key, value, cached_at)
            VALUES ('hourly', @json, @now)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, cached_at=excluded.cached_at;",
            new { json, now = DateTime.UtcNow.ToString("o") });
    }

    public async Task<TariffDto?> GetTariffAsync()
    {
        using var con = Open();
        var json = await con.QueryFirstOrDefaultAsync<string>("SELECT value FROM tariff_cache WHERE key = 'hourly'");
        if (string.IsNullOrEmpty(json)) return null;
        try { return System.Text.Json.JsonSerializer.Deserialize<TariffDto>(json); }
        catch { return null; }
    }

    // ========== Exemption Types Cache (lokal-first istisna) ==========

    public async Task UpsertExemptionTypesAsync(IEnumerable<ExemptionTypeRef> list)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        await con.ExecuteAsync("DELETE FROM exemption_types_cache;", transaction: tx);
        foreach (var e in list)
        {
            await con.ExecuteAsync(@"
                INSERT INTO exemption_types_cache (code, label, free_minutes, cached_at)
                VALUES (@Code, @Label, @FreeMinutes, @Now)
                ON CONFLICT(code) DO UPDATE SET
                    label=excluded.label, free_minutes=excluded.free_minutes, cached_at=excluded.cached_at;",
                new { e.Code, e.Label, e.FreeMinutes, Now = DateTime.UtcNow.ToString("o") },
                transaction: tx);
        }
        tx.Commit();
    }

    public async Task<List<ExemptionTypeRef>> GetExemptionTypesAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync<ExemptionTypeRef>(
            "SELECT code AS Code, label AS Label, free_minutes AS FreeMinutes FROM exemption_types_cache ORDER BY label");
        return rows.ToList();
    }

    // ========== VehicleLog Lookup (lokal araç bulma — backend gerekmez) ==========

    public async Task<VehicleLog?> FindParkedByPlateAsync(string branchId, string plate)
    {
        var clean = plate.Replace(" ", "").ToUpperInvariant();
        using var con = Open();
        var sql = @"SELECT id AS Id, branch_id AS BranchId, gate_id AS GateId, plate_number AS PlateNumber,
                           original_plate_number AS OriginalPlateNumber, entry_time AS EntryTime,
                           exit_time AS ExitTime, duration AS Duration, amount AS Amount,
                           status AS Status, notes AS Notes,
                           entry_image_path AS EntryImagePath, exit_image_path AS ExitImagePath,
                           exemption_type AS ExemptionType, exemption_note AS ExemptionNote,
                           synced AS Synced,
                           created_at AS CreatedAt, updated_at AS UpdatedAt
                    FROM vehicle_logs
                    WHERE branch_id = @branchId AND REPLACE(UPPER(plate_number), ' ', '') = @clean
                      AND status IN ('PARKED','PAYMENT_PENDING','EXITING','ENTRY_PENDING')
                    ORDER BY status='PARKED' DESC, created_at DESC
                    LIMIT 1";
        return await con.QueryFirstOrDefaultAsync<VehicleLog>(sql, new { branchId, clean });
    }

    /// <summary>
    /// Lokal vehicle_log'un plakasını düzeltir (OKUNAMADI → gerçek plaka). Orijinali
    /// original_plate_number'da korur, synced=0 yapar (gece push düzeltilmiş plakayı backend'e taşır).
    /// </summary>
    public async Task UpdateVehicleLogPlateAsync(string id, string newPlate)
    {
        var clean = (newPlate ?? "").Replace(" ", "").ToUpperInvariant();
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
    /// AnprView için lokal kayıt listesi — backend offline'da fallback.
    /// </summary>
    public async Task<List<VehicleLogFull>> GetRecentVehicleLogsAsync(string branchId, int sinceHours = 48, int limit = 500)
    {
        // DateTime parametresi Sqlite'a vehicle_logs kolonlarıyla AYNI formatta ("yyyy-MM-dd HH:mm:ss...")
        // bağlanır — string karşılaştırması böylece sınır gününde de doğru çalışır.
        var since = DateTime.Now.AddHours(-sinceHours);
        using var con = Open();
        // İçerideki araçlar yaşına bakılmaksızın listelenir (doluluk doğru kalsın);
        // ÇIKMIŞ kayıtlar ise çıkış zamanı pencere içindeyse gösterilir — eski çıkışlar hiç gelmez.
        var sql = @"SELECT id AS Id, plate_number AS PlateNumber, original_plate_number AS OriginalPlateNumber,
                           entry_time AS EntryTime, exit_time AS ExitTime, duration AS Duration,
                           amount AS Amount, status AS Status, notes AS Notes,
                           entry_image_path AS EntryImagePath, exit_image_path AS ExitImagePath,
                           created_at AS CreatedAt, updated_at AS UpdatedAt, branch_id AS BranchId
                    FROM vehicle_logs
                    WHERE branch_id = @branchId
                      AND (status != 'EXITED' OR COALESCE(exit_time, created_at) >= @since)
                    ORDER BY created_at DESC
                    LIMIT @limit";
        var rows = await con.QueryAsync<VehicleLogFull>(sql, new { branchId, since, limit });
        return rows.ToList();
    }

    /// <summary>
    /// Şube değişiminde çağrılır: master data cache'lerini siler (subscribers / freePlates / tariff).
    /// VehicleLog / Payment kuyruğuna dokunulmaz — unsynced kayıtlar push edilecek.
    /// </summary>
    public async Task ResetMasterCacheAsync()
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            DELETE FROM subscribers_cache;
            DELETE FROM free_plates_cache;
            DELETE FROM blacklist_cache;
            DELETE FROM tariff_cache;
            DELETE FROM subscription_tariffs_cache;
            DELETE FROM exemption_types_cache;
        ");
        _log.LogInformation("[LocalDb] Master cache sıfırlandı (subscribers/freePlates/blacklist/tariff/abonelik-tarifesi/exemptions)");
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

    /// <summary>Kimlik = e-posta VEYA kullanıcı adı (ikisi de küçük harfe çevrilerek aranır).</summary>
    public async Task<LocalUser?> FindUserByIdentifierAsync(string identifier)
    {
        using var con = Open();
        return await con.QueryFirstOrDefaultAsync<LocalUser>(@"
            SELECT id AS Id, email AS Email, username AS Username, name AS Name, password_hash AS PasswordHash,
                   role AS Role, branch_id AS BranchId, is_active AS IsActive
            FROM users_local WHERE (email = @id OR username = @id) AND is_active = 1",
            new { id = identifier.ToLowerInvariant().Trim() });
    }

    public async Task<List<LocalUser>> GetUsersAsync()
    {
        using var con = Open();
        var rows = await con.QueryAsync<LocalUser>(@"
            SELECT id AS Id, email AS Email, username AS Username, name AS Name, password_hash AS PasswordHash,
                   role AS Role, branch_id AS BranchId, is_active AS IsActive
            FROM users_local ORDER BY role, email");
        return rows.ToList();
    }

    public async Task UpsertUserAsync(LocalUser u, string source = "local")
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            INSERT INTO users_local (id, email, username, name, password_hash, role, branch_id, is_active, source, synced, created_at, updated_at)
            VALUES (@Id, @Email, @Username, @Name, @PasswordHash, @Role, @BranchId, @IsActive, @Source, 0, @Now, @Now)
            ON CONFLICT(id) DO UPDATE SET
                email = excluded.email, username = excluded.username, name = excluded.name, password_hash = excluded.password_hash,
                role = excluded.role, branch_id = excluded.branch_id, is_active = excluded.is_active,
                updated_at = excluded.updated_at, synced = 0;",
            new
            {
                u.Id, Email = u.Email.ToLowerInvariant().Trim(),
                Username = string.IsNullOrWhiteSpace(u.Username) ? null : u.Username.ToLowerInvariant().Trim(),
                u.Name, u.PasswordHash,
                u.Role, u.BranchId, IsActive = u.IsActive ? 1 : 0, Source = source,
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
    /// web'deki şifre değişiklikleri de böyle yansır. source='backend'. Etkilenen kullanıcı sayısını döner.</summary>
    public async Task<int> UpsertUsersFromBackendAsync(IEnumerable<UserCacheDto> users)
    {
        using var con = Open();
        con.Open();
        using var tx = con.BeginTransaction();
        int n = 0;
        foreach (var u in users)
        {
            if (string.IsNullOrWhiteSpace(u.Email) || string.IsNullOrWhiteSpace(u.PasswordHash)) continue;
            await con.ExecuteAsync(@"
                INSERT INTO users_local (id, email, username, name, password_hash, role, branch_id, is_active, source, synced, created_at, updated_at)
                VALUES (@Id, @Email, @Username, @Name, @PasswordHash, @Role, @BranchId, @IsActive, 'backend', 1, @Now, @Now)
                ON CONFLICT(email) DO UPDATE SET
                    username = excluded.username, name = excluded.name, password_hash = excluded.password_hash, role = excluded.role,
                    branch_id = excluded.branch_id, is_active = excluded.is_active,
                    source = 'backend', updated_at = excluded.updated_at;",
                new
                {
                    u.Id, Email = u.Email.ToLowerInvariant().Trim(),
                    Username = string.IsNullOrWhiteSpace(u.Username) ? null : u.Username.ToLowerInvariant().Trim(),
                    Name = u.Name ?? u.Email,
                    u.PasswordHash, Role = u.Role ?? "OPERATOR", BranchId = u.BranchId,
                    IsActive = u.IsActive ? 1 : 0, Now = DateTime.Now.ToString("o"),
                }, tx);
            n++;
        }
        tx.Commit();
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

    public async Task UpsertBranchConfigAsync(string branchId, bool paymentEnabled, bool invoiceEnabled, int vatRate)
    {
        if (string.IsNullOrEmpty(branchId)) return;
        using var con = Open();
        await con.ExecuteAsync(
            @"INSERT OR REPLACE INTO branch_config (branch_id, payment_enabled, invoice_enabled, vat_rate, cached_at)
              VALUES (@b, @p, @i, @v, @t);",
            new { b = branchId, p = paymentEnabled ? 1 : 0, i = invoiceEnabled ? 1 : 0, v = vatRate, t = DateTime.UtcNow.ToString("o") });
    }

    /// <summary>Şube ödeme aktif mi (cache). Kayıt yoksa VARSAYILAN true — mevcut ücretli davranış korunur (sync gelene kadar).</summary>
    public async Task<bool> GetBranchPaymentEnabledAsync(string branchId)
    {
        if (string.IsNullOrEmpty(branchId)) return true;
        using var con = Open();
        var v = await con.ExecuteScalarAsync<long?>(
            "SELECT payment_enabled FROM branch_config WHERE branch_id=@b LIMIT 1", new { b = branchId });
        return v is null || v != 0;   // kayıt yok → true; 1 → true; 0 → false
    }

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

    public async Task<bool> EnsureSeedBranchAsync(string id, string name)
    {
        using var con = Open();
        var count = await con.QueryFirstOrDefaultAsync<long>("SELECT COUNT(*) FROM branches_local");
        if (count > 0) return false;
        await UpsertBranchAsync(new LocalBranch
        {
            Id = id,
            Name = name,
            IsActive = true,
            Capacity = 100,
        }, source: "seed");
        _log.LogInformation("[LocalDb] Seed şube oluşturuldu: {name} ({id})", name, id);
        return true;
    }

    public async Task UpdateVehicleLogStatusAsync(string id, string status, DateTime? exitTime = null, decimal? amount = null, int? duration = null, string? appendNote = null, string? exemptionType = null, string? exemptionNote = null)
    {
        using var con = Open();
        await con.ExecuteAsync(@"
            UPDATE vehicle_logs SET
              status = @status,
              exit_time = COALESCE(@exit, exit_time),
              amount = COALESCE(@amount, amount),
              duration = COALESCE(@duration, duration),
              notes = CASE WHEN @note IS NULL THEN notes
                           WHEN notes IS NULL OR notes = '' THEN @note
                           ELSE notes || ' | ' || @note END,
              exemption_type = COALESCE(@exemptionType, exemption_type),
              exemption_note = COALESCE(@exemptionNote, exemption_note),
              updated_at = @now,
              synced = 0
            WHERE id = @id;",
            new
            {
                id, status,
                exit = exitTime?.ToString("o"),
                amount,
                duration,
                note = appendNote,
                exemptionType,
                exemptionNote,
                now = DateTime.Now.ToString("o"),
            });
    }
}
