using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

public partial class CameraEditDialog : Window
{
    private readonly CameraRecord? _existing;
    private readonly string _branchId;

    public CameraRecord? Saved { get; private set; }

    public CameraEditDialog(CameraRecord? existing, string branchId)
    {
        InitializeComponent();
        _existing = existing;
        _branchId = branchId;

        if (existing is not null)
        {
            HeaderTitle.Text = "Kamera Düzenle";
            NameBox.Text = existing.Name;
            IpBox.Text = existing.IpAddress;
            PortBox.Text = existing.Port.ToString();
            UserBox.Text = existing.Username;
            PassBox.Password = existing.Password ?? "";
            OutputIdBox.Text = existing.OutputId.ToString();
            ActiveBox.IsChecked = existing.IsActive;
            foreach (ComboBoxItem item in TypeBox.Items)
                if ((item.Tag as string) == existing.Type) item.IsSelected = true;
        }
        else
        {
            PortBox.Text = "80";
            OutputIdBox.Text = "1";
            (TypeBox.Items[0] as ComboBoxItem)!.IsSelected = true;
        }

        IpBox.TextChanged += (_, _) => UpdateUrls();
        PortBox.TextChanged += (_, _) => UpdateUrls();
        OutputIdBox.TextChanged += (_, _) => UpdateUrls();
        UpdateUrls();
    }

    private void UpdateUrls()
    {
        var ip = IpBox.Text.Trim();
        var port = PortBox.Text.Trim();
        var output = OutputIdBox.Text.Trim();
        if (string.IsNullOrEmpty(ip)) { UrlPreview1.Text = ""; UrlPreview2.Text = ""; return; }
        UrlPreview1.Text = $"Snapshot: http://{ip}:{port}/ISAPI/Streaming/channels/101/picture";
        UrlPreview2.Text = $"Bariyer:  PUT http://{ip}:{port}/ISAPI/System/IO/outputs/{output}/trigger";
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var name = NameBox.Text.Trim();
        var ip = IpBox.Text.Trim();
        if (name.Length < 2) { ShowError("Kamera adı gerekli"); return; }
        if (!System.Net.IPAddress.TryParse(ip, out _)) { ShowError("Geçerli bir IP adresi girin"); return; }
        if (!int.TryParse(PortBox.Text, out var port) || port < 1 || port > 65535) { ShowError("Port 1-65535 aralığında olmalı"); return; }
        if (!int.TryParse(OutputIdBox.Text, out var outputId) || outputId < 1) outputId = 1;
        var type = (TypeBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "ENTRY";

        Saved = new CameraRecord
        {
            Id = _existing?.Id ?? Guid.NewGuid().ToString(),
            BranchId = _branchId,
            GateId = _existing?.GateId,
            Name = name,
            IpAddress = ip,
            Port = port,
            Username = UserBox.Text.Trim(),
            Password = PassBox.Password,
            Type = type,
            OutputId = outputId,
            IsActive = ActiveBox.IsChecked == true,
            Source = _existing?.Source == "backend" ? "edited" : "local",
            Synced = false,
        };
        DialogResult = true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void ShowError(string msg) { ErrorText.Text = msg; ErrorText.Visibility = Visibility.Visible; }
}
