using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Aktif şube state'i + oturum kullanıcısının YETKİLİ şubeleri (şube izolasyonu).
///
/// Şube tanımı TEK KAYNAKTAN gelir: appsettings.json "Branches" bölümü (bu PC'nin şubeleri).
/// Config boşsa (eski kurulum) LocalDb'deki liste kullanılır.
///
/// İzolasyon kuralı: ADMIN → bu PC'deki tüm şubeler; diğer roller → kullanıcının atanmış şubeleri ∩ bu PC'nin şubeleri.
/// Login'de <see cref="SetAllowedFor"/> ile yetkili şubeler belirlenir; <see cref="SetActive(BranchOption)"/> yetkisiz
/// şubeyi reddeder; logout'ta <see cref="Clear"/> hem aktif şubeyi hem yetki listesini temizler.
/// </summary>
public class BranchContext
{
    private readonly LocalDb _db;
    private readonly ILogger<BranchContext> _log;
    private readonly List<BranchOption> _configBranches;
    private List<BranchOption> _branches = new();

    // Oturum yetkisi: _allowAll (ADMIN) veya _allowedIds (atanmış şubeler). Oturum yokken ikisi de boş → hiçbir şube.
    private bool _allowAll;
    private HashSet<string> _allowedIds = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Bu PC'de tanımlı tüm şubeler (yetkiden bağımsız).</summary>
    public IReadOnlyList<BranchOption> AllBranches => _branches;

    /// <summary>Oturumdaki kullanıcının seçebileceği şubeler (şube seçici/değiştirici YALNIZ bunu kullanmalı).</summary>
    public IReadOnlyList<BranchOption> AvailableBranches =>
        _allowAll ? _branches : _branches.Where(b => _allowedIds.Contains(b.Id)).ToList();

    public BranchOption? Current { get; private set; }

    public string? CurrentBranchId => Current?.Id;
    public string? CurrentBranchName => Current?.Name;
    public bool IsActive => Current is not null;

    public event EventHandler<BranchOption?>? BranchChanged;
    public event EventHandler? AvailableChanged;

    public BranchContext(IConfiguration config, LocalDb db, ILogger<BranchContext> log)
    {
        _db = db;
        _log = log;

        _configBranches = config.GetSection("Branches").GetChildren()
            .Select(s => new BranchOption(s["Id"] ?? "", s["Name"] ?? ""))
            .Where(b => !string.IsNullOrWhiteSpace(b.Id) && !string.IsNullOrWhiteSpace(b.Name))
            .ToList();

        if (_configBranches.Count > 0)
        {
            // Config'teki şubeleri LocalDb'ye yaz — isim değişikliği de yansısın
            foreach (var b in _configBranches)
            {
                try
                {
                    _db.UpsertBranchAsync(new LocalBranch { Id = b.Id, Name = b.Name, IsActive = true },
                        source: "config").GetAwaiter().GetResult();
                }
                catch (Exception ex) { _log.LogWarning(ex, "[Branch] Config şubesi LocalDb'ye yazılamadı: {id}", b.Id); }
            }
            _log.LogInformation("[Branch] {n} şube config'ten yüklendi", _configBranches.Count);
        }

        Reload();
    }

    public void Reload()
    {
        // Config'de şube tanımlıysa tek kaynak config'tir
        if (_configBranches.Count > 0)
        {
            _branches = _configBranches.ToList();
            AvailableChanged?.Invoke(this, EventArgs.Empty);
            return;
        }
        try
        {
            var rows = _db.GetBranchesAsync().GetAwaiter().GetResult();
            _branches = rows.Select(b => new BranchOption(b.Id, b.Name)).ToList();
            AvailableChanged?.Invoke(this, EventArgs.Empty);
            _log.LogInformation("[Branch] {n} şube LocalDb'den yüklendi", _branches.Count);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Branch] LocalDb şube yükleme hatası");
            _branches = new();
        }
    }

    /// <summary>
    /// Kullanıcının bu PC'de çalışabileceği şubeler: ADMIN → tümü; diğerleri → atanmış şubeler ∩ bu PC'nin şubeleri.
    /// Atanmış şube listesi boşsa eski tek-şube alanı (BranchId) kullanılır; ikisi de boşsa boş liste (giriş reddedilir).
    /// </summary>
    public IReadOnlyList<BranchOption> ComputeAllowed(AuthUser user)
    {
        if (user.IsAdmin) return _branches.ToList();
        var assigned = new HashSet<string>(
            user.BranchIds.Where(id => !string.IsNullOrWhiteSpace(id)), StringComparer.OrdinalIgnoreCase);
        if (assigned.Count == 0 && !string.IsNullOrWhiteSpace(user.BranchId))
            assigned.Add(user.BranchId!);
        return _branches.Where(b => assigned.Contains(b.Id)).ToList();
    }

    /// <summary>Login sonrası oturum yetkisini ayarlar. Yetkili şube yoksa false döner (çağıran girişi reddetmeli).</summary>
    public bool SetAllowedFor(AuthUser user)
    {
        var allowed = ComputeAllowed(user);
        _allowAll = user.IsAdmin;
        _allowedIds = new HashSet<string>(allowed.Select(b => b.Id), StringComparer.OrdinalIgnoreCase);
        // Önceki oturumdan kalan aktif şube bu kullanıcıya yetkisizse düşür
        if (Current is not null && !IsAllowed(Current.Id))
        {
            Current = null;
            BranchChanged?.Invoke(this, null);
        }
        AvailableChanged?.Invoke(this, EventArgs.Empty);
        _log.LogInformation("[Branch] Oturum yetkisi: {role} → {n} şube ({names})", user.Role,
            allowed.Count, string.Join(", ", allowed.Select(b => b.Name)));
        return allowed.Count > 0;
    }

    public bool IsAllowed(string branchId) =>
        _branches.Any(b => b.Id.Equals(branchId, StringComparison.OrdinalIgnoreCase))
        && (_allowAll || _allowedIds.Contains(branchId));

    public void SetActive(BranchOption branch)
    {
        if (!IsAllowed(branch.Id))
            throw new InvalidOperationException($"Bu kullanıcı '{branch.Name}' şubesine yetkili değil.");
        if (Current?.Id == branch.Id) return;
        Current = branch;
        _log.LogInformation("[Branch] Aktif şube: {name} ({id})", branch.Name, branch.Id);
        BranchChanged?.Invoke(this, branch);
    }

    public void SetActive(string branchId)
    {
        var match = AvailableBranches.FirstOrDefault(b => b.Id.Equals(branchId, StringComparison.OrdinalIgnoreCase))
            ?? throw new InvalidOperationException($"Şube yetkili listede değil: {branchId}");
        SetActive(match);
    }

    /// <summary>Logout: aktif şubeyi ve oturum yetkisini temizler.</summary>
    public void Clear()
    {
        _allowAll = false;
        _allowedIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        AvailableChanged?.Invoke(this, EventArgs.Empty);
        if (Current is null) return;
        _log.LogInformation("[Branch] Aktif şube temizlendi (logout)");
        Current = null;
        BranchChanged?.Invoke(this, null);
    }
}

public record BranchOption(string Id, string Name);
