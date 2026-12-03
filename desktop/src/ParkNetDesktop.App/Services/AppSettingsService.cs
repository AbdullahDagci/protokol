using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services;

/// <summary>
/// appsettings.json okuma/yazma — UI'dan ayar değiştirildiğinde dosyaya yazar.
/// JsonNode kullanarak yapı bozulmaz, sadece değiştirilen değerler güncellenir.
/// Değişiklik sonrası uygulama yeniden başlatılmalı (IConfiguration runtime'da değişmez).
/// DİKKAT: Uygulama config'i %APPDATA%\ParkNetDesktop\appsettings.json'dan okur (App.OnStartup,
/// Velopack update-safe) — bu servis de AYNI dosyaya yazmalı; exe klasöründeki kopya yalnızca
/// ilk kurulum seed'idir, okunmaz.
/// </summary>
public class AppSettingsService
{
    private readonly ILogger<AppSettingsService> _log;
    private readonly string _path;

    public AppSettingsService(ILogger<AppSettingsService> log)
    {
        _log = log;
        _path = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "ParkNetDesktop", "appsettings.json");
        if (!File.Exists(_path))
        {
            _log.LogWarning("[Settings] appsettings.json bulunamadı: {p}", _path);
        }
    }

    public string FilePath => _path;

    /// <summary>Tüm JSON'u node olarak oku.</summary>
    public JsonObject Read()
    {
        if (!File.Exists(_path)) return new JsonObject();
        var text = File.ReadAllText(_path);
        var node = JsonNode.Parse(text);
        return node as JsonObject ?? new JsonObject();
    }

    /// <summary>"Branch:Name" gibi dotted/colon path ile değer oku.</summary>
    public string? GetString(string path)
    {
        var node = NavigateTo(Read(), path, create: false);
        return node?.GetValue<string>();
    }

    public int? GetInt(string path)
    {
        var node = NavigateTo(Read(), path, create: false);
        try { return node?.GetValue<int>(); } catch { return null; }
    }

    public string[] GetStringArray(string path)
    {
        var node = NavigateTo(Read(), path, create: false);
        if (node is JsonArray arr)
            return arr.Where(n => n is JsonValue).Select(n => n!.GetValue<string>()).ToArray();
        return Array.Empty<string>();
    }

    /// <summary>
    /// "Branches" array'ini güncelle — her şube {Id, Name} objesi olarak yazılır.
    /// </summary>
    public void UpdateBranches(IEnumerable<(string Id, string Name)> branches)
    {
        var root = Read();
        var arr = new JsonArray();
        foreach (var (id, name) in branches)
        {
            arr.Add(new JsonObject
            {
                ["Id"] = id,
                ["Name"] = name,
            });
        }
        root["Branches"] = arr;
        // Legacy "Branch" tek bloku kaldırılır
        root.Remove("Branch");
        var opts = new JsonSerializerOptions { WriteIndented = true };
        File.WriteAllText(_path, root.ToJsonString(opts));
        _log.LogInformation("[Settings] Branches güncellendi: {n} şube", arr.Count);
    }

    /// <summary>Birden fazla path:value çiftini tek dosya yazımında günceller.</summary>
    public void UpdateAndSave(Dictionary<string, object?> updates)
    {
        var root = Read();
        foreach (var (path, value) in updates)
        {
            SetValue(root, path, value);
        }
        var opts = new JsonSerializerOptions { WriteIndented = true };
        var json = root.ToJsonString(opts);
        File.WriteAllText(_path, json);
        _log.LogInformation("[Settings] {n} ayar yazıldı: {keys}", updates.Count, string.Join(", ", updates.Keys));
    }

    private static JsonNode? NavigateTo(JsonObject root, string path, bool create)
    {
        var parts = path.Split(new[] { ':', '.' }, StringSplitOptions.RemoveEmptyEntries);
        JsonNode? current = root;
        foreach (var part in parts)
        {
            if (current is not JsonObject obj) return null;
            if (!obj.ContainsKey(part))
            {
                if (!create) return null;
                obj[part] = new JsonObject();
            }
            current = obj[part];
        }
        return current;
    }

    private static void SetValue(JsonObject root, string path, object? value)
    {
        var parts = path.Split(new[] { ':', '.' }, StringSplitOptions.RemoveEmptyEntries);
        JsonObject current = root;
        for (int i = 0; i < parts.Length - 1; i++)
        {
            var part = parts[i];
            if (current[part] is not JsonObject next)
            {
                next = new JsonObject();
                current[part] = next;
            }
            current = next;
        }
        var leaf = parts[^1];
        current[leaf] = value switch
        {
            null => null,
            string s => JsonValue.Create(s),
            int n => JsonValue.Create(n),
            long l => JsonValue.Create(l),
            bool b => JsonValue.Create(b),
            double d => JsonValue.Create(d),
            string[] arr => new JsonArray(arr.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray()),
            _ => JsonValue.Create(value.ToString()),
        };
    }
}
