using System.IO;
using System.Net.Http;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class PhotoPreviewDialog : Window
{
    public PhotoPreviewDialog(VehicleLogFull v)
    {
        InitializeComponent();
        var api = App.GetService<ApiClient>();
        var baseUrl = api.BaseUrl.TrimEnd('/');
        // Lokal path varsa onu kullan, yoksa cloud URL'e düş
        string? entrySrc = (!string.IsNullOrEmpty(v.EntryImagePath) && File.Exists(v.EntryImagePath))
            ? v.EntryImagePath
            : (string.IsNullOrEmpty(v.EntryImageUrl) ? null : baseUrl + v.EntryImageUrl);
        string? exitSrc = (!string.IsNullOrEmpty(v.ExitImagePath) && File.Exists(v.ExitImagePath))
            ? v.ExitImagePath
            : (string.IsNullOrEmpty(v.ExitImageUrl) ? null : baseUrl + v.ExitImageUrl);

        HeaderPlate.Text = v.PlateNumber;
        HeaderTime.Text = (v.ExitTime ?? v.EntryTime).ToString("dd.MM.yyyy HH:mm:ss");

        EntryMissing.Visibility = entrySrc is null ? Visibility.Visible : Visibility.Collapsed;
        ExitMissing.Visibility  = exitSrc  is null ? Visibility.Visible : Visibility.Collapsed;

        KeyDown += (s, e) => { if (e.Key == Key.Escape) Close(); };

        // Async yükle: lokal path → File.Open, http(s) → HttpClient
        Loaded += async (_, _) =>
        {
            if (entrySrc is not null) EntryImage.Source = await LoadAsync(api.Http, entrySrc);
            if (exitSrc  is not null) ExitImage.Source  = await LoadAsync(api.Http, exitSrc);
            if (EntryImage.Source is null && entrySrc is not null) EntryMissing.Text = "Giriş fotoğrafı yüklenemedi";
            if (ExitImage.Source  is null && exitSrc  is not null) ExitMissing.Text  = "Çıkış fotoğrafı yüklenemedi";
            if (EntryImage.Source is null) EntryMissing.Visibility = Visibility.Visible;
            if (ExitImage.Source  is null) ExitMissing.Visibility  = Visibility.Visible;
        };
    }

    private static async Task<BitmapImage?> LoadAsync(HttpClient http, string src)
    {
        if (src.StartsWith("http", StringComparison.OrdinalIgnoreCase))
            return await DownloadAsync(http, src);
        try
        {
            var bytes = await File.ReadAllBytesAsync(src);
            using var ms = new MemoryStream(bytes);
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.StreamSource = ms;
            bmp.EndInit();
            bmp.Freeze();
            return bmp;
        }
        catch (Exception ex)
        {
            Serilog.Log.Warning("[Photo] Lokal okuma hatası: {src} — {msg}", src, ex.Message);
            return null;
        }
    }

    private static async Task<BitmapImage?> DownloadAsync(HttpClient http, string url)
    {
        try
        {
            var resp = await http.GetAsync(url);
            if (!resp.IsSuccessStatusCode)
            {
                Serilog.Log.Warning("[Photo] HTTP {code} for {url}", (int)resp.StatusCode, url);
                return null;
            }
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
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[Photo] indirme hatası: {url}", url);
            return null;
        }
    }
}
