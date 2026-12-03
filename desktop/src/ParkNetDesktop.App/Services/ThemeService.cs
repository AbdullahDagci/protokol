using System.IO;
using System.Windows;
using System.Windows.Media;

namespace ParkNetDesktop.Services;

/// <summary>
/// Tema paketleri: arka plan tonu (BgPrimary/Secondary/Card/Sidebar/Border) + vurgu (AccentCyan)
/// birlikte değişir. Fırçalar uygulamada tek nesne olarak paylaşıldığından (StaticResource +
/// DynamicResource) .Color değişimi canlı yeniden boyar. Seçim %APPDATA%'da kalıcı tutulur.
///
/// Not: Açık (light) tema yok — view'lerdeki gömülü sabit koyu hex'ler (dialog bg, grid başlık vb.)
/// nedeniyle koyu paketlerle sınırlıdır.
/// </summary>
public static class ThemeService
{
    /// <summary>UI önizleme için sadeleştirilmiş paket bilgisi.</summary>
    public record ThemePack(string Key, string Name, string Bg, string Card, string Accent);

    // Her paket: değiştirilen fırça anahtarı → hex. (Text* sabit kalır — tüm paketler koyu.)
    private static readonly Dictionary<string, (string Name, Dictionary<string, string> Colors)> _packs = new()
    {
        ["gece-mavisi"] = ("Gece Mavisi", new()
        {
            ["BgPrimary"] = "#0a0e1a", ["BgSecondary"] = "#111827", ["BgCard"] = "#1a2236",
            ["BgSidebar"] = "#0c1221", ["Border"] = "#2a3654", ["AccentCyan"] = "#0ea5e9",
        }),
        ["komur"] = ("Kömür", new()
        {
            ["BgPrimary"] = "#0e0e11", ["BgSecondary"] = "#17171c", ["BgCard"] = "#1e1e25",
            ["BgSidebar"] = "#141418", ["Border"] = "#34343d", ["AccentCyan"] = "#0ea5e9",
        }),
        ["gece-yarisi"] = ("Gece Yarısı", new()
        {
            ["BgPrimary"] = "#05070d", ["BgSecondary"] = "#0b0f1a", ["BgCard"] = "#121826",
            ["BgSidebar"] = "#080b14", ["Border"] = "#1f2a40", ["AccentCyan"] = "#3b82f6",
        }),
        ["okyanus"] = ("Okyanus", new()
        {
            ["BgPrimary"] = "#061417", ["BgSecondary"] = "#0a1f24", ["BgCard"] = "#0f2a31",
            ["BgSidebar"] = "#081a1e", ["Border"] = "#1d4651", ["AccentCyan"] = "#14b8a6",
        }),
        ["orman"] = ("Orman", new()
        {
            ["BgPrimary"] = "#0a130c", ["BgSecondary"] = "#101d14", ["BgCard"] = "#16261b",
            ["BgSidebar"] = "#0c190f", ["Border"] = "#234630", ["AccentCyan"] = "#22c55e",
        }),
        ["mor-gece"] = ("Mor Gece", new()
        {
            ["BgPrimary"] = "#110a18", ["BgSecondary"] = "#1a1126", ["BgCard"] = "#221a30",
            ["BgSidebar"] = "#160c1f", ["Border"] = "#382a4a", ["AccentCyan"] = "#a855f7",
        }),
        ["bordo"] = ("Bordo", new()
        {
            ["BgPrimary"] = "#140a0d", ["BgSecondary"] = "#201117", ["BgCard"] = "#2a1820",
            ["BgSidebar"] = "#1a0c12", ["Border"] = "#45283a", ["AccentCyan"] = "#f43f5e",
        }),
    };

    public const string DefaultPack = "gece-mavisi";
    public static string CurrentPack { get; private set; } = DefaultPack;

    public static IReadOnlyList<ThemePack> Packs =>
        _packs.Select(kv => new ThemePack(
            kv.Key, kv.Value.Name,
            kv.Value.Colors["BgPrimary"], kv.Value.Colors["BgCard"], kv.Value.Colors["AccentCyan"]))
        .ToList();

    private static string FilePath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ParkNetDesktop", "theme.txt");

    private static void SetBrush(string key, string hex)
    {
        try
        {
            var color = (Color)ColorConverter.ConvertFromString(hex)!;
            if (Application.Current?.Resources[key] is SolidColorBrush b && !b.IsFrozen)
                b.Color = color;
            else if (Application.Current is not null)
                Application.Current.Resources[key] = new SolidColorBrush(color);
        }
        catch (Exception ex)
        {
            Serilog.Log.Warning(ex, "[Theme] {key} uygulanamadı ({hex})", key, hex);
        }
    }

    /// <summary>Tema paketini canlı uygula (tüm arka plan + vurgu fırçalarını değiştirir).</summary>
    public static void ApplyPack(string key)
    {
        if (!_packs.TryGetValue(key, out var pack))
        {
            // Geriye dönük: eski theme.txt sadece accent hex'i içeriyor olabilir
            if (key.StartsWith("#")) { SetBrush("AccentCyan", key); return; }
            key = DefaultPack;
            pack = _packs[key];
        }
        foreach (var (brushKey, hex) in pack.Colors) SetBrush(brushKey, hex);
        CurrentPack = key;
    }

    public static void Save(string key)
    {
        CurrentPack = key;
        try { File.WriteAllText(FilePath, key); }
        catch (Exception ex) { Serilog.Log.Warning(ex, "[Theme] Tema kaydedilemedi"); }
    }

    /// <summary>Açılışta kayıtlı temayı uygula. Application.Resources hazır olduktan sonra çağrılmalı.</summary>
    public static void Init()
    {
        try
        {
            if (File.Exists(FilePath))
            {
                var key = File.ReadAllText(FilePath).Trim();
                if (!string.IsNullOrEmpty(key)) ApplyPack(key);
            }
        }
        catch (Exception ex)
        {
            Serilog.Log.Warning(ex, "[Theme] Tema yüklenemedi");
        }
    }
}
