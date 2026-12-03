namespace ParkNetDesktop.Models;

/// <summary>İzinli (ücretsiz) plaka — backend /api/sync/free-plates/{branchId}. Kurum/şirket bilgisi bilgi modalı için.</summary>
public record FreePlateDto(
    string PlateNumber,
    string? Name = null,
    string? Reason = null,
    string? Description = null,
    string? InstitutionName = null,
    string? CompanyName = null);

/// <summary>Giriş/çıkış bilgi modalı için plaka kategorisi: izinli plaka veya tanımsız.</summary>
public enum PlateKind { None, FreePlate }

/// <summary>Plaka sorgu sonucu (aktif şubenin izinli plaka cache'inden).</summary>
public record PlateInfo(PlateKind Kind, string? Name = null, string? InstitutionName = null, string? CompanyName = null, string? Description = null)
{
    public static readonly PlateInfo None = new(PlateKind.None);
    public bool IsFreePlate => Kind == PlateKind.FreePlate;
}

/// <summary>Kullanıcı cache (backend /api/sync/users). Offline login için users_local'a yazılır; PasswordHash = backend BCrypt hash'i.
/// BranchIds = atanmış tüm şubeler (ADMIN için boş = tüm şubeler); BranchId = ilk atanmış şube (eski alan).</summary>
public record UserCacheDto(string Id, string Email, string? Username, string Name, string PasswordHash, string Role,
    string? BranchId, List<string>? BranchIds, bool IsActive);

public record BlacklistDto(string PlateNumber, string? Reason, string? Notes);
public record BlacklistMatch(string Reason, string? Notes);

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

public class VehicleLogFull
{
    public string Id { get; set; } = "";
    public string PlateNumber { get; set; } = "";
    public string? OriginalPlateNumber { get; set; }
    public DateTime EntryTime { get; set; }
    public DateTime? ExitTime { get; set; }
    public int? Duration { get; set; }
    public string Status { get; set; } = "PARKED";
    public string? Notes { get; set; }
    public string? EntryImageUrl { get; set; }
    public string? ExitImageUrl { get; set; }
    public string? EntryImagePath { get; set; }  // Lokal disk path (ANPR snapshot)
    public string? ExitImagePath { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public string BranchId { get; set; } = "";

    // İzinli plaka bilgisi (lokal sorguda aktif şubenin izinli plaka cache'inden LEFT JOIN ile dolar)
    public string? FreePlateNumber { get; set; }
    public string? FreePlateName { get; set; }
    public string? InstitutionName { get; set; }
    public string? CompanyName { get; set; }
    public bool IsFreePlate => !string.IsNullOrEmpty(FreePlateNumber);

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
            if (IsFreePlate) return "#16a34a";                // İzinli plaka
            if (Status != "EXITED") return "#84cc16";         // İçeride (operatör onaylı)
            return "#94a3b8";                                 // Çıktı
        }
    }

    public string TypeLabel => IsFreePlate ? "İZİNLİ" : "ONAYLI";

    /// <summary>İzinli plaka sahibi: Kurum / Şirket / Ad (boş olanlar atlanır).</summary>
    public string TypeName
    {
        get
        {
            if (!IsFreePlate) return "";
            var parts = new[] { InstitutionName, CompanyName, FreePlateName }
                .Where(s => !string.IsNullOrWhiteSpace(s)).Distinct();
            return string.Join(" — ", parts);
        }
    }

    public string StatusLabel => Status switch
    {
        "EXITED" => "Çıktı",
        "ENTRY_PENDING" => "Giriş Bekliyor",
        _ => "İçeride",
    };
}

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
    public string Status { get; set; } = "PARKED"; // PARKED | EXITED
    public string? Notes { get; set; }
    public string? EntryImagePath { get; set; }  // Lokal disk path (ANPR snapshot)
    public string? ExitImagePath { get; set; }
    public bool Synced { get; set; } = false;
    public DateTime CreatedAt { get; set; } = DateTime.Now;
    public DateTime UpdatedAt { get; set; } = DateTime.Now;
}

/// <summary>Backend'den gelen {id, name} referansı (kurum / şirket).</summary>
public record NamedRef(string? Id, string? Name);

/// <summary>İzinli plaka listesi satırı (backend /api/free-plates veya lokal cache).</summary>
public class FreePlateFull
{
    public string Id { get; set; } = "";
    public string PlateNumber { get; set; } = "";
    public string? Name { get; set; }
    public string? Description { get; set; }
    public string? Reason { get; set; }
    public bool IsActive { get; set; } = true;
    public NamedRef? Institution { get; set; }
    public NamedRef? Company { get; set; }

    public string? InstitutionName => Institution?.Name;
    public string? CompanyName => Company?.Name;
}

/// <summary>Günlük geçiş özeti (backend /api/dashboard/stats veya lokal kayıtlardan).</summary>
public record DashboardStats(
    int TotalBranches,
    int TotalCapacity,
    int TotalParked,
    int TotalAvailable,
    int OccupancyRate,
    int TodayEntries,
    int TodayExits);

/// <summary>LocalDb users_local tablosu — offline auth için.</summary>
public class LocalUser
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string Email { get; set; } = "";
    public string? Username { get; set; }
    public string Name { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public string Role { get; set; } = "OPERATOR";
    /// <summary>Eski tek-şube alanı (uyumluluk) — atanmış ilk şube.</summary>
    public string? BranchId { get; set; }
    /// <summary>Atanmış tüm şubeler (users_local.branch_ids, virgülle ayrılmış). ADMIN için boş.</summary>
    public List<string> BranchIds { get; set; } = new();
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
