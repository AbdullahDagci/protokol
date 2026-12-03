namespace ParkNetDesktop.Models;

public record SubscriberDto(string PlateNumber, string Name, DateTime ValidUntil, DateTime? ValidFrom = null);

public record FreePlateDto(string PlateNumber, string? Reason, string? Description = null, string? ExemptionLabel = null);

/// <summary>Giriş/çıkış bilgi modalı için plaka kategorisi (abone / ücretsiz plaka / normal).</summary>
public enum PlateKind { None, Subscriber, FreePlate }

/// <summary>Şube konfigürasyonu (backend /api/sync/branch-config). paymentEnabled giriş/çıkış davranışını belirler.</summary>
public record BranchConfigDto(bool PaymentEnabled, bool InvoiceEnabled, int VatRate);

/// <summary>Kullanıcı cache (backend /api/sync/users). Offline login için users_local'a yazılır; PasswordHash = backend BCrypt hash'i.</summary>
public record UserCacheDto(string Id, string Email, string? Username, string Name, string PasswordHash, string Role, string? BranchId, bool IsActive);

public record BlacklistDto(string PlateNumber, string? Reason, string? Notes);
public record BlacklistMatch(string Reason, string? Notes);

/// <summary>Geçmiş ödenmemiş borç (vehicle_logs PAYMENT_PENDING) — kara liste çıkışında toplanır.</summary>
public record PastDebt(string Id, decimal Amount, DateTime EntryTime, DateTime? ExitTime, int? Duration);

/// <summary>Operatörce yönetilen lokal kara liste kaydı (blacklist_local — CRUD + sync push).</summary>
public class BlacklistLocal
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string PlateNumber { get; set; } = "";
    public string Reason { get; set; } = "";
    public string? Notes { get; set; }
    public bool IsActive { get; set; } = true;
}

public record CameraDto(string IpAddress, string Type, string Username, string Password, int OutputId);

public record TariffDto(decimal? Price, decimal? FirstHourPrice, decimal? ExtraHourPrice, decimal? MaxDailyPrice, List<TariffBracket> Brackets);

public record TariffBracket(decimal Price, int MinMinutes, int MaxMinutes);

public record VehicleInsideDto(string PlateNumber, DateTime EntryTime);

public class VehicleLogFull
{
    public string Id { get; set; } = "";
    public string PlateNumber { get; set; } = "";
    public string? OriginalPlateNumber { get; set; }
    public DateTime EntryTime { get; set; }
    public DateTime? ExitTime { get; set; }
    public int? Duration { get; set; }
    public decimal? Amount { get; set; }
    public string Status { get; set; } = "PARKED";
    public bool IsSubscriber { get; set; }
    public string? SubscriberId { get; set; }
    public string? Notes { get; set; }
    public string? EntryImageUrl { get; set; }
    public string? ExitImageUrl { get; set; }
    public string? EntryImagePath { get; set; }  // Lokal disk path (ANPR snapshot)
    public string? ExitImagePath { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public string BranchId { get; set; } = "";
    public SubscriberRef? Subscriber { get; set; }
    public FreePlateRef? FreePlate { get; set; }
    public PaymentRef? Payment { get; set; }

    // UI yardımcıları
    public string CameraLabel => ExitTime.HasValue ? "ÇIKIŞ" : "GİRİŞ";
    public string LatestTime => (ExitTime ?? EntryTime).ToString("dd.MM.yyyy\nHH:mm:ss");
    public string ThumbnailUrl => ExitImageUrl ?? EntryImageUrl ?? "";
    /// <summary>Lokal foto path öncelikli — yoksa cloud URL fallback.</summary>
    public string FullPhotoUrl
    {
        get
        {
            // Önce lokal disk path (ANPR snapshot ile kaydedildiyse)
            var localPath = ExitImagePath ?? EntryImagePath;
            if (!string.IsNullOrEmpty(localPath) && System.IO.File.Exists(localPath))
                return localPath;
            // Sonra cloud URL
            var rel = ThumbnailUrl;
            if (string.IsNullOrEmpty(rel)) return "";
            if (rel.StartsWith("http")) return rel;
            return $"{App.GetService<Services.ApiClient>().BaseUrl.TrimEnd('/')}{rel}";
        }
    }
    public string StatusDotColor
    {
        get
        {
            if (PlateNumber == "OKUNAMADI") return "#ef4444";
            if (Status == "PAYMENT_PENDING") return "#f59e0b";
            if (!string.IsNullOrEmpty(SubscriberId)) return "#22c55e";  // Abone
            if (FreePlate is not null) return "#16a34a";                 // Ücretsiz
            if (Status == "PARKED" || Status == "EXITING") return "#84cc16"; // Otomatik açma
            return "#94a3b8";  // Ücretli / normal
        }
    }

    public string TypeLabel
    {
        get
        {
            if (!string.IsNullOrEmpty(SubscriberId)) return "ABONE";
            if (FreePlate is not null || (IsSubscriber && string.IsNullOrEmpty(SubscriberId))) return "ÜCRETSİZ";
            if (!string.IsNullOrEmpty(Notes) && Notes.Contains("[İstisna:", StringComparison.OrdinalIgnoreCase)) return "İSTİSNA";
            return "ÜCRETLİ";
        }
    }

    public string TypeName
    {
        get
        {
            if (!string.IsNullOrEmpty(SubscriberId)) return Subscriber?.Name ?? "";
            if (FreePlate is not null) return FreePlate.Name + (string.IsNullOrEmpty(FreePlate.Description) ? "" : $" — {FreePlate.Description}");
            return "";
        }
    }

    public string StatusLabel => Status switch
    {
        "PARKED" => "İçeride",
        "PAYMENT_PENDING" => "Ödeme Bekliyor",
        "EXITING" => "Çıkış Yapılıyor",
        "EXITED" => "Çıktı",
        "ENTRY_PENDING" => "Giriş Bekliyor",
        _ => Status
    };
}

public class ExemptionTypeRef
{
    public string Id { get; set; } = "";
    public string Code { get; set; } = "";
    public string Label { get; set; } = "";
    public int FreeMinutes { get; set; }
}

public record SubscriberRef(string? Name);
public record FreePlateRef(string? Name, string? Description, string? Reason, string? Type);
public record PaymentRef(string? Id, string? PaymentMethod, decimal? Amount, string? Status);

public class VehicleLog
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string BranchId { get; set; } = "";
    public string? GateId { get; set; }
    public string PlateNumber { get; set; } = "";
    public string? OriginalPlateNumber { get; set; }
    public DateTime EntryTime { get; set; }
    public DateTime? ExitTime { get; set; }
    public int? Duration { get; set; }
    public decimal? Amount { get; set; }
    public string Status { get; set; } = "PARKED"; // PARKED | EXITING | EXITED | PAYMENT_PENDING
    public string? Notes { get; set; }
    public string? EntryImagePath { get; set; }  // Lokal disk path (ANPR snapshot)
    public string? ExitImagePath { get; set; }
    public string? ExemptionType { get; set; }    // Uygulanan istisna kodu (lokal-first)
    public string? ExemptionNote { get; set; }    // Operatör istisna notu
    public bool Synced { get; set; } = false;
    public DateTime CreatedAt { get; set; } = DateTime.Now;
    public DateTime UpdatedAt { get; set; } = DateTime.Now;
}

public class Payment
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string VehicleLogId { get; set; } = "";
    public string BranchId { get; set; } = "";
    public string? GateId { get; set; }
    public decimal Amount { get; set; }
    public string PaymentMethod { get; set; } = "KENTKART"; // KENTKART | FREE | OTHER
    public string Status { get; set; } = "COMPLETED"; // COMPLETED | FAILED
    public string? CardNumber { get; set; }
    public string? TransactionNumber { get; set; }
    public DateTime PaidAt { get; set; } = DateTime.Now;
    public bool Synced { get; set; } = false;
}

public record SubscriberFull(
    string Id,
    string PlateNumber,
    string Name,
    string? Phone,
    string Status,
    DateTime? StartDate,
    DateTime? EndDate,
    string? PaymentMethod,
    bool IsStaff)
{
    /// <summary>Bitişe kalan tam gün (negatif = süresi geçmiş). EndDate yoksa null. Gün bazlı (saat değil).</summary>
    public int? RemainingDays =>
        EndDate is { } end ? (int)Math.Ceiling((end.Date - DateTime.Now.Date).TotalDays) : null;

    /// <summary>Kalan gün etiketi: "26 gün" / "1 gün" / "Bugün" / "5 gün geçti" / "—" (tarih yok).</summary>
    public string RemainingDaysLabel
    {
        get
        {
            if (RemainingDays is not int d) return "—";
            if (d == 0) return "Bugün";
            return d > 0 ? $"{d} gün" : $"{-d} gün geçti";
        }
    }

    /// <summary>Kalan güne göre renk kategorisi (XAML DataTrigger): OK (>7) / SOON (0-7, bugün dahil) / EXPIRED (geçmiş) / NONE.</summary>
    public string RemainingState
    {
        get
        {
            if (RemainingDays is not int d) return "NONE";
            if (d < 0) return "EXPIRED";        // bugün biten henüz dolmuş sayılmaz (DURUM=ACTIVE ile tutarlı)
            return d <= 7 ? "SOON" : "OK";
        }
    }
}

/// <summary>LocalDb subscribers_local — operatörce yönetilen aboneler (sync ile backend'e push edilir).
/// ValidUntil/TariffId/StartDate yalnız POS tahsilatlı işlemle (kayıt/yenileme/tarife değişikliği) değişir;
/// tahsilatsız düzenleme yalnız kimlik/fatura alanlarını değiştirir.</summary>
public class SubscriberLocal
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string PlateNumber { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Phone { get; set; }
    public DateTime? ValidUntil { get; set; }
    public DateTime? StartDate { get; set; }
    public bool IsStaff { get; set; }
    public bool IsActive { get; set; } = true;

    // Tarife (abonelik planı) — POS tahsilatlı işlemde belirlenir
    public string? TariffId { get; set; }
    public string? TariffName { get; set; }
    public string? TariffType { get; set; }    // DAILY | WEEKLY | MONTHLY | YEARLY

    public string VehicleType { get; set; } = "BINEK";   // BINEK | BUYUK

    // Fatura bilgileri (operatör Bireysel/Kurumsal seçer)
    public string InvoiceType { get; set; } = "BIREYSEL"; // BIREYSEL | KURUMSAL
    public string? TcNo { get; set; }
    public string? CompanyName { get; set; }
    public string? TaxNo { get; set; }
    public string? TaxOffice { get; set; }
    public string? CompanyAddress { get; set; }
}

/// <summary>Abonelik tarifesi (backend /api/sync/subscription-tariffs) — offline plan seçimi için cache'lenir.</summary>
public record SubscriptionTariff(string Id, string Name, string Type, decimal Price, string? Unit, string? VehicleType)
{
    /// <summary>Plan + araç tipi + fiyat etiketi: "Aylık Tam Gün · Büyük — ₺4.000,00" (aynı adlı planları ayırır).</summary>
    public string Display
    {
        get
        {
            var vt = VehicleType?.ToUpperInvariant() switch { "BINEK" => " · Binek", "BUYUK" => " · Büyük", _ => "" };
            return $"{Name}{vt} — ₺{Price:N2}";
        }
    }
    /// <summary>Bu tarifeden başlangıca göre bitiş tarihi (YEARLY +1 yıl, WEEKLY +7 gün, DAILY +1 gün, diğer +1 ay).</summary>
    public DateTime ComputeEnd(DateTime start) => Type?.ToUpperInvariant() switch
    {
        "YEARLY" => start.AddYears(1),
        "WEEKLY" => start.AddDays(7),
        "DAILY"  => start.AddDays(1),
        _         => start.AddMonths(1),   // MONTHLY (varsayılan)
    };
}

/// <summary>LocalDb subscription_events_local — abone finansal işlemi (yeni/yenileme/tarife değişikliği + POS ödemesi).
/// Local-first kayıt + sync (anında; başarısızsa 23:00). Idempotency: TransactionId (POS slip) backend'de UNIQUE.</summary>
public class SubscriptionEventLocal
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string SubscriberId { get; set; } = "";
    public string PlateNumber { get; set; } = "";
    public string BranchId { get; set; } = "";
    public string Kind { get; set; } = "NEW";    // NEW | RENEW | TARIFF_CHANGE
    public string? TariffId { get; set; }
    public string? TariffName { get; set; }
    public decimal Amount { get; set; }
    public string PaymentMethod { get; set; } = "TEMASSIZ_KART";
    public string? TransactionId { get; set; }   // POS slip no
    public string? CardLast4 { get; set; }
    public DateTime PaidAt { get; set; } = DateTime.Now;
    public DateTime? StartDate { get; set; }
    public DateTime? NewValidUntil { get; set; }
    public bool Synced { get; set; }
}

public record FreePlateFull(
    string Id,
    string PlateNumber,
    string Name,
    string? Description,
    string? Reason,
    string Type,
    bool IsActive);

public record TariffFull(
    string Id,
    string Name,
    string Type,
    decimal Price,
    int? MinMinutes,
    int? MaxMinutes,
    decimal? FirstHourPrice,
    decimal? ExtraHourPrice,
    decimal? MaxDailyPrice,
    bool IsActive);

public record DashboardStats(
    int TotalBranches,
    int TotalCapacity,
    int TotalParked,
    int TotalAvailable,
    int OccupancyRate,
    int ActiveSubscribers,
    decimal TodayRevenue,
    int TodayEntries,
    int TodayExits);

public record AlertItem(
    string Id,
    string Type,
    string Severity,
    string Title,
    DateTime CreatedAt,
    string? PlateNumber,
    string? BranchName,
    bool Resolved);

/// <summary>LocalDb users_local tablosu — offline auth için.</summary>
public class LocalUser
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string Email { get; set; } = "";
    public string? Username { get; set; }
    public string Name { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public string Role { get; set; } = "OPERATOR";
    public string? BranchId { get; set; }
    public bool IsActive { get; set; } = true;
}

/// <summary>LocalDb branches_local tablosu — offline branch CRUD için.</summary>
public class LocalBranch
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string Name { get; set; } = "";
    public string? Address { get; set; }
    public string? City { get; set; } = "Erzurum";
    public string? District { get; set; }
    public int? Capacity { get; set; }
    public bool IsActive { get; set; } = true;
}

/// <summary>LocalDb'deki kamera kaydının tam temsili — Settings UI'da kullanılır.</summary>
public class CameraRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string BranchId { get; set; } = "";
    public string? GateId { get; set; }
    public string Name { get; set; } = "";
    public string IpAddress { get; set; } = "";
    public int Port { get; set; } = 80;
    public string Username { get; set; } = "admin";
    public string Password { get; set; } = "";
    public string Type { get; set; } = "ENTRY"; // ENTRY | EXIT | BOTH
    public int OutputId { get; set; } = 1;
    public bool IsActive { get; set; } = true;
    public string Source { get; set; } = "local"; // local | backend | edited
    public bool Synced { get; set; } = false;
    public string UpdatedAt { get; set; } = "";
}

public class CameraInfo
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string IpAddress { get; set; } = "";
    public int Port { get; set; } = 80;
    public string Username { get; set; } = "admin";
    public string Password { get; set; } = "";
    public string Type { get; set; } = "ENTRY"; // ENTRY | EXIT | BOTH
    public int OutputId { get; set; } = 1;

    public string RtspMainUrl => $"rtsp://{Uri.EscapeDataString(Username)}:{Uri.EscapeDataString(Password)}@{IpAddress}:554/Streaming/Channels/101";
    public string RtspSubUrl  => $"rtsp://{Uri.EscapeDataString(Username)}:{Uri.EscapeDataString(Password)}@{IpAddress}:554/Streaming/Channels/102";
    public string SnapshotUrl => $"http://{IpAddress}:{Port}/ISAPI/Streaming/channels/101/picture";
}
