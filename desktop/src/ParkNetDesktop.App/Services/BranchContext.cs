using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Aktif şube state'i. Login esnasında SetActive ile set edilir, logout'ta Clear.
/// Daha önce config'ten okunan "Branch:Id" runtime'da bu servisten okunmalı.
///
/// Şube tanımı TEK KAYNAKTAN gelir: appsettings.json "Branches" bölümü.
/// Config'de şube tanımlıysa liste odur; LocalDb yalnızca lokal kayıtların
/// (branch_config, raporlar) FK bütünlüğü için güncel tutulur.
/// Config boşsa (eski kurulum) LocalDb'deki liste kullanılır.
/// </summary>
public class BranchContext
{
    private readonly LocalDb _db;
    private readonly ILogger<BranchContext> _log;
    private readonly List<BranchOption> _configBranches;
    private List<BranchOption> _branches = new();

    public IReadOnlyList<BranchOption> AvailableBranches => _branches;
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

    public void SetActive(BranchOption branch)
    {
        if (Current?.Id == branch.Id) return;
        Current = branch;
        _log.LogInformation("[Branch] Aktif şube: {name} ({id})", branch.Name, branch.Id);
        BranchChanged?.Invoke(this, branch);
    }

    public void SetActive(string branchId)
    {
        var match = AvailableBranches.FirstOrDefault(b => b.Id == branchId);
        if (match is null)
            throw new InvalidOperationException($"Şube allowed list'te değil: {branchId}");
        SetActive(match);
    }

    public void Clear()
    {
        if (Current is null) return;
        _log.LogInformation("[Branch] Aktif şube temizlendi (logout)");
        Current = null;
        BranchChanged?.Invoke(this, null);
    }
}

public record BranchOption(string Id, string Name);
