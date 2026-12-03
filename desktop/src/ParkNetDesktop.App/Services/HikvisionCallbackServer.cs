using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Xml;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services;

/// <summary>
/// Hikvision kameralarının HTTP Push (ANPR callback) isteklerini dinler.
/// Hafif TcpListener tabanlı (HttpListener/http.sys DEĞİL) → urlacl/yönetici GEREKMEZ; per-user (admin'siz) çalışır.
/// Kameralar bu PC'nin IP:port adresine POST atar; XML parse edilip plaka çıkarılır, AnprDetected tetiklenir.
/// </summary>
public class HikvisionCallbackServer : IDisposable
{
    private readonly TcpListener _listener;
    private readonly int _port;
    private readonly ILogger<HikvisionCallbackServer> _log;
    private CancellationTokenSource? _cts;
    private Task? _loopTask;

    public event EventHandler<AnprEventArgs>? AnprDetected;

    /// <summary>HTTP push dinleyicisi başarıyla başladıysa true.</summary>
    public bool IsListening { get; private set; }

    public HikvisionCallbackServer(IConfiguration config, ILogger<HikvisionCallbackServer> log)
    {
        _log = log;
        _port = int.Parse(config["LocalServer:Port"] ?? "3001");
        // Tüm arayüzler (0.0.0.0). Ham soket bind'i (port >= 1024) admin/urlacl gerektirmez — HttpListener'dan farkı bu.
        _listener = new TcpListener(IPAddress.Any, _port);
    }

    public void Start()
    {
        try
        {
            _cts = new CancellationTokenSource();
            _listener.Start();
            IsListening = true;
            _log.LogInformation("[HikvisionCallback] Dinleniyor (TCP): 0.0.0.0:{port}  →  /hikvision/anpr-event/ , /api/hikvision/anpr-event/", _port);
            _loopTask = Task.Run(() => AcceptLoopAsync(_cts.Token));
        }
        catch (Exception ex)
        {
            // Bind başarısızsa ÇÖKERTME — HTTP push yedek kanaldır; ana kanal alertStream (giden) devam eder.
            IsListening = false;
            _log.LogWarning(ex, "[HikvisionCallback] HTTP push dinleyici başlatılamadı (port {port}) — alertStream ile devam", _port);
        }
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            TcpClient client;
            try { client = await _listener.AcceptTcpClientAsync(ct); }
            catch (OperationCanceledException) { break; }
            catch (Exception ex) when (ct.IsCancellationRequested) { _log.LogDebug(ex, "[HikvisionCallback] Listener iptal"); break; }
            catch (Exception ex) { _log.LogError(ex, "[HikvisionCallback] Accept hatası"); continue; }

            _ = Task.Run(() => HandleAsync(client, ct));
        }
    }

    private async Task HandleAsync(TcpClient client, CancellationToken ct)
    {
        var ip = (client.Client.RemoteEndPoint as IPEndPoint)?.Address?.ToString() ?? "?";
        try
        {
            using (client)
            using (var stream = client.GetStream())
            {
                // Takılı bağlantı handler task'ini sızdırmasın — istek okuması için 10 sn üst sınır
                using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                readCts.CancelAfter(TimeSpan.FromSeconds(10));
                var raw = await ReadRequestBodyAsync(stream, readCts.Token);

                // Hızlı 200 yanıt — kamera kısa sürede cevap bekler (geciken cevap push'u durdurur)
                var okBody = Encoding.UTF8.GetBytes(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\"?><ResponseStatus><statusCode>1</statusCode><statusString>OK</statusString></ResponseStatus>");
                var headerBytes = Encoding.ASCII.GetBytes(
                    $"HTTP/1.1 200 OK\r\nContent-Type: application/xml\r\nContent-Length: {okBody.Length}\r\nConnection: close\r\n\r\n");
                await stream.WriteAsync(headerBytes, ct);
                await stream.WriteAsync(okBody, ct);
                await stream.FlushAsync(ct);

                if (raw.Length > 0) ParseAndEmit(raw, ip);
            }
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[HikvisionCallback] Handle hatası ({ip})", ip);
        }
    }

    /// <summary>HTTP isteğini oku: header sonunu (\r\n\r\n) bul, Content-Length kadar gövdeyi tam oku ve döndür.</summary>
    private static async Task<byte[]> ReadRequestBodyAsync(NetworkStream stream, CancellationToken ct)
    {
        var buffer = new MemoryStream();
        var tmp = new byte[8192];
        int headerEnd = -1;

        // Header bloğunu (\r\n\r\n'e kadar) oku
        while (headerEnd < 0)
        {
            var n = await stream.ReadAsync(tmp, ct);
            if (n <= 0) break;
            buffer.Write(tmp, 0, n);
            var snap = buffer.ToArray();
            headerEnd = IndexOfDoubleCrlf(snap);
            if (buffer.Length > 25_000_000) break; // güvenlik üst sınırı (~25MB)
        }

        var all = buffer.ToArray();
        if (headerEnd < 0) return all;  // header bütünlenmedi — eldekini ver

        // Content-Length oku
        int contentLength = -1;
        var headerText = Encoding.ASCII.GetString(all, 0, headerEnd);
        foreach (var line in headerText.Split("\r\n"))
        {
            if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)
                && int.TryParse(line.AsSpan("Content-Length:".Length).Trim(), out var cl))
            {
                contentLength = cl;
                break;
            }
        }

        var bodyStart = headerEnd + 4;
        var bodyHave = all.Length - bodyStart;

        if (contentLength < 0)
            return bodyHave > 0 ? all[bodyStart..] : Array.Empty<byte>();  // Content-Length yoksa eldekini ver

        // Gövdeyi Content-Length'e tamamla
        var body = new byte[contentLength];
        var copy = Math.Min(Math.Max(0, bodyHave), contentLength);
        if (copy > 0) Array.Copy(all, bodyStart, body, 0, copy);
        var total = copy;
        while (total < contentLength)
        {
            var n = await stream.ReadAsync(body.AsMemory(total, contentLength - total), ct);
            if (n <= 0) break;
            total += n;
        }
        return body;
    }

    private static int IndexOfDoubleCrlf(byte[] arr)
    {
        for (int i = 0; i + 3 < arr.Length; i++)
            if (arr[i] == 13 && arr[i + 1] == 10 && arr[i + 2] == 13 && arr[i + 3] == 10)
                return i;
        return -1;
    }

    private void ParseAndEmit(byte[] raw, string sourceIp)
    {
        try
        {
            // multipart/form-data ya da düz XML olabilir. XML kısmını yakala:
            var text = Encoding.UTF8.GetString(raw);
            var xmlStart = text.IndexOf("<?xml", StringComparison.OrdinalIgnoreCase);
            if (xmlStart < 0) xmlStart = text.IndexOf("<EventNotificationAlert", StringComparison.OrdinalIgnoreCase);
            if (xmlStart < 0) { _log.LogDebug("[HikvisionCallback] XML bulunamadı ({ip})", sourceIp); return; }

            // XML sonu — </EventNotificationAlert>
            var xmlEnd = text.IndexOf("</EventNotificationAlert>", xmlStart, StringComparison.OrdinalIgnoreCase);
            if (xmlEnd < 0) xmlEnd = text.Length;
            else xmlEnd += "</EventNotificationAlert>".Length;
            var xml = text.Substring(xmlStart, Math.Min(xmlEnd - xmlStart, text.Length - xmlStart));

            var doc = new XmlDocument();
            doc.LoadXml(xml);
            var nsmgr = new XmlNamespaceManager(doc.NameTable);
            nsmgr.AddNamespace("h", doc.DocumentElement?.NamespaceURI ?? "");

            string GetValue(params string[] paths)
            {
                foreach (var p in paths)
                {
                    var node = doc.SelectSingleNode(p, nsmgr) ?? doc.SelectSingleNode(p.Replace("h:", ""));
                    if (node != null && !string.IsNullOrWhiteSpace(node.InnerText)) return node.InnerText.Trim();
                }
                return "";
            }

            var plate = GetValue("//h:licensePlate", "//licensePlate", "//h:plateNumber", "//plateNumber");
            var direction = GetValue("//h:direction", "//direction").ToLowerInvariant(); // forward / reverse
            var confidence = GetValue("//h:confidenceLevel", "//confidenceLevel");

            if (string.IsNullOrWhiteSpace(plate) || plate.Equals("unknown", StringComparison.OrdinalIgnoreCase))
            {
                _log.LogWarning("[HikvisionCallback] Plaka okunamadı (UNKNOWN) — IP: {ip}", sourceIp);
                AnprDetected?.Invoke(this, new AnprEventArgs("OKUNAMADI", direction, sourceIp, confidence, raw));
                return;
            }

            plate = plate.ToUpperInvariant().Replace(" ", "");
            _log.LogInformation("[HikvisionCallback] Plaka: {plate} | yön: {dir} | güven: {conf}% | IP: {ip}", plate, direction, confidence, sourceIp);
            AnprDetected?.Invoke(this, new AnprEventArgs(plate, direction, sourceIp, confidence, raw));
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[HikvisionCallback] Parse hatası");
        }
    }

    public void Stop()
    {
        _cts?.Cancel();
        try { _listener.Stop(); } catch { }
        try { _loopTask?.Wait(2000); } catch { }
    }

    public void Dispose() => Stop();
}

public record AnprEventArgs(string Plate, string Direction, string SourceIp, string Confidence, byte[] RawBody)
{
    /// <summary>Tanıma anında kameranın olaya gömdüğü JPEG (alertStream'de XML'i izleyen image part'ı).
    /// Doluysa giriş/çıkış fotoğrafı olarak doğrudan kullanılır — canlı snapshot'a göre anında ve doğru kareli.
    /// Null ise canlı snapshot'a düşülür (HTTP push yedek kanal / parse edilemeyen durum).</summary>
    public byte[]? Image { get; init; }
}
