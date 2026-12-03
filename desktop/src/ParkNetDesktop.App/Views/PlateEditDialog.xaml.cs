using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class PlateEditDialog : Window
{
    private readonly string _vehicleLogId;
    private readonly ApiClient _api;
    private bool _formatting;

    public string? NewPlate { get; private set; }

    public PlateEditDialog(string vehicleLogId, string oldPlate, string? entryImageUrl = null, string? entryImagePath = null)
    {
        InitializeComponent();
        _vehicleLogId = vehicleLogId;
        _api = App.GetService<ApiClient>();
        OldPlateText.Text = $"Mevcut: {oldPlate}";
        if (oldPlate != "OKUNAMADI") PlateBox.Text = FormatPlate(oldPlate);

        Loaded += async (_, _) =>
        {
            PlateBox.Focus();
            PlateBox.SelectAll();

            // Lokal path öncelikli, yoksa cloud URL
            if (!string.IsNullOrEmpty(entryImagePath) && File.Exists(entryImagePath))
            {
                EntryImage.Source = await LoadLocalAsync(entryImagePath);
            }
            else if (!string.IsNullOrEmpty(entryImageUrl))
            {
                var baseUrl = _api.BaseUrl.TrimEnd('/');
                var url = entryImageUrl.StartsWith("http") ? entryImageUrl : baseUrl + entryImageUrl;
                EntryImage.Source = await DownloadAsync(_api.Http, url);
            }
            if (EntryImage.Source is null) EntryMissing.Visibility = Visibility.Visible;
        };
    }

    private static async Task<BitmapImage?> LoadLocalAsync(string path)
    {
        try
        {
            var bytes = await File.ReadAllBytesAsync(path);
            using var ms = new MemoryStream(bytes);
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.StreamSource = ms;
            bmp.EndInit();
            bmp.Freeze();
            return bmp;
        }
        catch { return null; }
    }

    private void PlateBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) Save_Click(sender, e);
        else if (e.Key == Key.Escape) Cancel_Click(sender, e);
    }

    private void PlateBox_TextChanged(object sender, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (_formatting) return;
        _formatting = true;
        try
        {
            var caretAtEnd = PlateBox.CaretIndex >= PlateBox.Text.Length;
            var formatted = FormatPlate(PlateBox.Text);
            if (formatted != PlateBox.Text)
            {
                PlateBox.Text = formatted;
                PlateBox.CaretIndex = caretAtEnd ? formatted.Length : Math.Min(PlateBox.CaretIndex, formatted.Length);
            }
        }
        finally { _formatting = false; }
    }

    private static string FormatPlate(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        var clean = Regex.Replace(raw, "[^A-Za-z0-9]", "").ToUpperInvariant();
        if (clean.Length == 0) return "";
        var sb = new StringBuilder();
        int i = 0;
        while (i < clean.Length && i < 2 && char.IsDigit(clean[i])) { sb.Append(clean[i]); i++; }
        if (i < clean.Length && char.IsLetter(clean[i])) sb.Append(' ');
        int lc = 0;
        while (i < clean.Length && lc < 3 && char.IsLetter(clean[i])) { sb.Append(clean[i]); i++; lc++; }
        if (i < clean.Length && char.IsDigit(clean[i])) sb.Append(' ');
        int dc = 0;
        while (i < clean.Length && dc < 4 && char.IsDigit(clean[i])) { sb.Append(clean[i]); i++; dc++; }
        if (i < clean.Length) sb.Append(clean.Substring(i));
        return sb.ToString();
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        var plate = Regex.Replace(PlateBox.Text ?? "", "[^A-Z0-9]", "", RegexOptions.IgnoreCase).ToUpperInvariant();
        if (plate.Length < 5) { Show("Geçerli bir plaka girin"); return; }
        try
        {
            // Lokal-first: lokal kaydı güncelle (OKUNAMADI dahil çalışır; gece push düzeltmeyi backend'e taşır).
            await App.GetService<LocalDb>().UpdateVehicleLogPlateAsync(_vehicleLogId, plate);
            // Backend'de zaten varsa (online/senkronize kayıt) orada da düzelt — best-effort, hata yutulur.
            try { await _api.EditPlateAsync(_vehicleLogId, plate); } catch { }
            NewPlate = plate;
            DialogResult = true;
        }
        catch (Exception ex) { Show(ex.Message); }
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void Show(string m) { ErrorText.Text = m; ErrorText.Visibility = Visibility.Visible; }

    private static async Task<BitmapImage?> DownloadAsync(HttpClient http, string url)
    {
        try
        {
            var resp = await http.GetAsync(url);
            if (!resp.IsSuccessStatusCode) return null;
            var bytes = await resp.Content.ReadAsByteArrayAsync();
            using var ms = new MemoryStream(bytes);
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.StreamSource = ms;
            bmp.EndInit();
            bmp.Freeze();
            return bmp;
        }
        catch { return null; }
    }
}
