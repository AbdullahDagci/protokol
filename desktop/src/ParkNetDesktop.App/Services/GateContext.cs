using Microsoft.Extensions.Configuration;

namespace ParkNetDesktop.Services;

/// <summary>
/// Bu PC'nin atandığı kapı (gate) bilgisi — multi-gate per branch ortamlarında
/// her PC kendi kapısını bilir. appsettings.json'daki "Gate" bölümünden okunur.
///
/// Tek-kapılı kurulumda Id boş bırakılabilir; o zaman tüm şube kameralarına bakılır
/// ve kapı etiketi UI'da gösterilmez.
/// </summary>
public class GateContext
{
    public string? Id { get; }
    public string? Name { get; }
    public IReadOnlyList<string> CameraIps { get; }
    public bool IsConfigured => !string.IsNullOrWhiteSpace(Id);

    public GateContext(IConfiguration config)
    {
        Id = config["Gate:Id"];
        Name = config["Gate:Name"];
        CameraIps = config.GetSection("Gate:CameraIps").Get<string[]>() ?? Array.Empty<string>();
    }

    public string DisplayName => string.IsNullOrEmpty(Name) ? "—" : Name;
}
