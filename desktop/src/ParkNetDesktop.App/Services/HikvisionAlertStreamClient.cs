using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Xml;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Hikvision ISAPI alertStream istemcisi.
/// Her kameraya `/ISAPI/Event/notification/alertStream` üzerinden uzun-ömürlü GET
/// açar, multipart/mixed olarak gelen olayları parse edip AnprDetected event'i
/// ile yayınlar. Kameranın HTTP Listening tarafına config gerekmez —
/// tek gereksinim: kamerada LPR'ın etkin olması.
///
/// Bağlantı koparsa exponential backoff ile yeniden dener.
/// </summary>
public class HikvisionAlertStreamClient : IDisposable
{
    private readonly CameraService _cameras;
    private readonly ILogger<HikvisionAlertStreamClient> _log;
    private CancellationTokenSource? _cts;
    private readonly List<Task> _streamTasks = new();
    private readonly object _gate = new();

    public event EventHandler<AnprEventArgs>? AnprDetected;

    public HikvisionAlertStreamClient(CameraService cameras, ILogger<HikvisionAlertStreamClient> log)
    {
        _cameras = cameras;
        _log = log;
    }

    public void Start()
    {
        lock (_gate)
        {
            if (_cts is not null) return;
            _cts = new CancellationTokenSource();
            foreach (var cam in _cameras.Cameras)
                _streamTasks.Add(Task.Run(() => StreamCameraLoopAsync(cam, _cts.Token)));
            _log.LogInformation("[AlertStream] {n} kamera için alert stream başlatıldı", _streamTasks.Count);
        }
    }

    /// <summary>Kameralar yeniden yüklendiğinde (branch switch) tüm stream'leri yeniden başlat.</summary>
    public void Restart()
    {
        Stop();
        Start();
    }

    public void Stop()
    {
        CancellationTokenSource? toCancel;
        List<Task> toWait;
        lock (_gate)
        {
            toCancel = _cts;
            toWait = new List<Task>(_streamTasks);
            _cts = null;
            _streamTasks.Clear();
        }
        toCancel?.Cancel();
        try { Task.WhenAll(toWait).Wait(2000); } catch { }
        toCancel?.Dispose();
    }

    public void Dispose() => Stop();

    private async Task StreamCameraLoopAsync(CameraInfo cam, CancellationToken ct)
    {
        var backoff = TimeSpan.FromSeconds(2);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await ListenAsync(cam, ct);
                backoff = TimeSpan.FromSeconds(2);
            }
            catch (OperationCanceledException) { return; }
            catch (Exception ex)
            {
                _log.LogWarning("[AlertStream] {cam} ({ip}) bağlantı kesildi: {msg} — {sec:F0}sn sonra reconnect",
                    cam.Name, cam.IpAddress, ex.Message, backoff.TotalSeconds);
            }
            try { await Task.Delay(backoff, ct); } catch (OperationCanceledException) { return; }
            backoff = TimeSpan.FromSeconds(Math.Min(backoff.TotalSeconds * 1.5, 30));
        }
    }

    private async Task ListenAsync(CameraInfo cam, CancellationToken ct)
    {
        using var handler = new HttpClientHandler
        {
            Credentials = new NetworkCredential(cam.Username, cam.Password),
            PreAuthenticate = false, // Hikvision Digest: ilk istek 401 alır, sonra auth header'ı eklenip retry
        };
        using var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.Add("User-Agent", "ParkNetDesktop/1.0");

        var url = $"http://{cam.IpAddress}:{cam.Port}/ISAPI/Event/notification/alertStream";
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        using var resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!resp.IsSuccessStatusCode)
            throw new HttpRequestException($"HTTP {(int)resp.StatusCode} ({resp.ReasonPhrase}) from {url}");

        var boundary = resp.Content.Headers.ContentType?.Parameters
            .FirstOrDefault(p => p.Name.Equals("boundary", StringComparison.OrdinalIgnoreCase))?.Value?.Trim('"');
        if (string.IsNullOrEmpty(boundary))
            throw new InvalidOperationException("alertStream multipart boundary header yok");

        _log.LogInformation("[AlertStream] {cam} ({ip}) bağlandı — boundary={b}", cam.Name, cam.IpAddress, boundary);

        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        await ParseStreamAsync(stream, boundary, cam, ct);
    }

    /// <summary>Bir ANPR XML part'ından çıkarılan veri. Olay HEMEN ateşlenir (gömülü foto beklenmez).</summary>
    private readonly record struct AnprParsed(string Plate, string Direction, string Confidence, int Pics, byte[] Xml);

    private async Task ParseStreamAsync(Stream stream, string boundary, CameraInfo cam, CancellationToken ct)
    {
        var boundaryLine = "--" + boundary;

        // İlk boundary'ye kadar olan preamble'ı atla
        await SkipToBoundaryAsync(stream, boundaryLine, ct);

        // ÖNEMLİ: Olayı XML (plaka) gelir gelmez ATEŞLE — gömülü JPEG'leri BEKLEME.
        // Kamera tanıma resimlerini 3-7 sn geç gönderiyor; beklersek bariyer/modal o kadar gecikir.
        // Foto, çağıran tarafta canlı snapshot ile (algılama anında başlatılarak) alınır.
        while (!ct.IsCancellationRequested)
        {
            // Boundary sonrası ya "\r\n" (yeni part) ya da "--\r\n" (stream sonu)
            var b1 = await ReadByteAsync(stream, ct);
            if (b1 < 0) break;
            if (b1 == '-') break; // muhtemelen "--" stream sonu
            if (b1 != '\r') continue;
            var b2 = await ReadByteAsync(stream, ct);
            if (b2 != '\n') continue;

            // Headers: "Content-Type:" + "Content-Length:" + boş satır
            var headers = await ReadHeadersAsync(stream, ct);
            int contentLength = -1;
            string contentType = "";
            foreach (var h in headers)
            {
                if (h.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    int.TryParse(h.AsSpan(15).Trim(), out contentLength);
                else if (h.StartsWith("Content-Type:", StringComparison.OrdinalIgnoreCase))
                    contentType = h.Substring(13).Trim();
            }

            if (contentLength < 0)
            {
                // Olağan dışı — bir sonraki boundary'ye atla
                await SkipToBoundaryAsync(stream, boundaryLine, ct);
                continue;
            }

            // Body'yi tam contentLength byte oku
            var body = new byte[contentLength];
            int total = 0;
            while (total < contentLength)
            {
                var n = await stream.ReadAsync(body.AsMemory(total, contentLength - total), ct);
                if (n == 0) throw new IOException("Stream body ortasında kapandı");
                total += n;
            }

            // Body sonrası: "\r\n--boundary" gelecek → SkipToBoundary tüm öneki yutar
            await SkipToBoundaryAsync(stream, boundaryLine, ct);

            // Sadece XML part'ları işle (jpeg vb. atlanır) — olayı HEMEN ateşle (gömülü foto beklemeden).
            if (contentType.Contains("xml", StringComparison.OrdinalIgnoreCase))
            {
                var parsed = ParseAnprXml(body, cam);
                if (parsed is not null)
                {
                    var p = parsed.Value;
                    AnprDetected?.Invoke(this, new AnprEventArgs(p.Plate, p.Direction, cam.IpAddress, p.Confidence, p.Xml));
                }
            }
        }
    }

    private static async Task<int> ReadByteAsync(Stream s, CancellationToken ct)
    {
        var buf = new byte[1];
        var n = await s.ReadAsync(buf.AsMemory(0, 1), ct);
        return n == 0 ? -1 : buf[0];
    }

    private static async Task<List<string>> ReadHeadersAsync(Stream s, CancellationToken ct)
    {
        var lines = new List<string>();
        var sb = new StringBuilder();
        while (true)
        {
            var b = await ReadByteAsync(s, ct);
            if (b < 0) throw new IOException("Header okuma sırasında EOF");
            if (b == '\r')
            {
                var lf = await ReadByteAsync(s, ct);
                if (lf != '\n') throw new IOException("Header'da hatalı CRLF");
                if (sb.Length == 0) break; // boş satır → header sonu
                lines.Add(sb.ToString());
                sb.Clear();
            }
            else
            {
                sb.Append((char)b);
            }
        }
        return lines;
    }

    private static async Task SkipToBoundaryAsync(Stream s, string boundaryLine, CancellationToken ct)
    {
        var target = Encoding.ASCII.GetBytes(boundaryLine);
        int matchIdx = 0;
        while (true)
        {
            var b = await ReadByteAsync(s, ct);
            if (b < 0) throw new IOException("Boundary öncesi EOF");
            if (b == target[matchIdx])
            {
                matchIdx++;
                if (matchIdx == target.Length) return;
            }
            else
            {
                matchIdx = (b == target[0]) ? 1 : 0;
            }
        }
    }

    /// <summary>ANPR XML part'ını parse eder. ANPR/araç olayıysa (plaka veya tanıma) AnprParsed döner; değilse (heartbeat/IO) null.
    /// Olayı BURADA ateşlemez — çağıran, gömülü foto'yu iliştirdikten sonra ateşler.</summary>
    private AnprParsed? ParseAnprXml(byte[] xmlBytes, CameraInfo cam)
    {
        try
        {
            var text = Encoding.UTF8.GetString(xmlBytes);
            var xmlStart = text.IndexOf("<?xml", StringComparison.OrdinalIgnoreCase);
            if (xmlStart < 0) xmlStart = text.IndexOf("<EventNotificationAlert", StringComparison.OrdinalIgnoreCase);
            if (xmlStart < 0) return null;
            var xml = text.Substring(xmlStart);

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

            // ANPR / Vehicle Detection olayı mı? (alertStream her tür event yollar)
            var eventType = GetValue("//h:eventType", "//eventType").ToLowerInvariant();
            var plate = GetValue("//h:licensePlate", "//licensePlate", "//h:plateNumber", "//plateNumber",
                                  "//h:LicensePlate", "//h:vehicleInfo/h:licensePlate");

            // Plaka yoksa ve event ANPR-ilgili değilse skip (heartbeat, IO, motion vb.)
            if (string.IsNullOrEmpty(plate) &&
                !eventType.Contains("vehicle") && !eventType.Contains("plate") &&
                !eventType.Contains("anpr") && !eventType.Contains("traffic"))
                return null;

            var direction = GetValue("//h:direction", "//direction").ToLowerInvariant();
            var confidence = GetValue("//h:confidenceLevel", "//confidenceLevel", "//h:plateLevel", "//plateLevel");
            // Kameranın olaya iliştireceği foto sayısı (yoksa 1 varsay → tek tanıma karesi beklenir).
            var pics = int.TryParse(GetValue("//h:detectionPicturesNumber", "//detectionPicturesNumber", "//h:picNum", "//picNum"), out var n) ? n : 1;

            if (string.IsNullOrWhiteSpace(plate) || plate.Equals("unknown", StringComparison.OrdinalIgnoreCase))
            {
                _log.LogWarning("[AlertStream] Plaka okunamadı (UNKNOWN) — IP: {ip} event: {ev}", cam.IpAddress, eventType);
                return new AnprParsed("OKUNAMADI", direction, confidence, pics, xmlBytes);
            }

            plate = plate.ToUpperInvariant().Replace(" ", "");
            _log.LogInformation("[AlertStream] Plaka: {plate} | yön: {dir} | güven: {conf}% | foto: {pics} | IP: {ip}",
                plate, direction, confidence, pics, cam.IpAddress);
            return new AnprParsed(plate, direction, confidence, pics, xmlBytes);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[AlertStream] XML parse hatası — IP: {ip}", cam.IpAddress);
            return null;
        }
    }
}
