using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Websocket.Client;

namespace ParkNetDesktop.Services;

/// <summary>
/// Kentkart SerialBridge istemcisi (WebSocket).
/// Validatöre `debit` komutu gönderir, sonucu bekler. Gerekirse `cancel-command` ile keser.
/// </summary>
public class BridgeClient
{
    private readonly Uri _url;
    private readonly int _defaultTimeoutMs;
    private readonly ILogger<BridgeClient> _log;
    private static readonly SemaphoreSlim _queue = new(1, 1);

    public BridgeClient(IConfiguration config, ILogger<BridgeClient> log)
    {
        _log = log;
        _url = new Uri(config["SerialBridge:Url"] ?? "ws://localhost:4000");
        _defaultTimeoutMs = int.Parse(config["SerialBridge:DebitTimeoutMs"] ?? "70000");
    }

    /// <summary>
    /// Validatörden debit (kart okutma + tahsilat) yap.
    /// </summary>
    public async Task<DebitResult> DebitAsync(decimal amount, string transactionId, int? timeoutMs = null, CancellationToken ct = default)
    {
        await _queue.WaitAsync(ct); // Aynı validatöre eşzamanlı debit gönderme
        try
        {
            return await DebitInternalAsync(amount, transactionId, timeoutMs ?? _defaultTimeoutMs, ct);
        }
        finally
        {
            _queue.Release();
        }
    }

    private async Task<DebitResult> DebitInternalAsync(decimal amount, string transactionId, int timeoutMs, CancellationToken ct)
    {
        var requestId = $"dbt_{DateTime.UtcNow.Ticks}_{Random.Shared.Next(0, 9999)}";
        var tcs = new TaskCompletionSource<DebitResult>(TaskCreationOptions.RunContinuationsAsynchronously);

        using var ws = new WebsocketClient(_url) { ReconnectTimeout = null };
        ws.MessageReceived.Subscribe(msg =>
        {
            try
            {
                if (msg.Text is null) return;
                using var doc = JsonDocument.Parse(msg.Text);
                var root = doc.RootElement;
                if (root.TryGetProperty("type", out var t) && t.GetString() == "debit-result")
                {
                    if (root.TryGetProperty("requestId", out var r) && r.GetString() != requestId) return;
                    var success = root.GetProperty("success").GetBoolean();
                    var data = root.TryGetProperty("data", out var d) ? d : default;
                    var card = data.ValueKind == JsonValueKind.Object && data.TryGetProperty("cardNumber", out var c) ? c.GetString() : null;
                    var txNo = data.ValueKind == JsonValueKind.Object && data.TryGetProperty("transactionNumber", out var x) ? x.GetString() : null;
                    var error = root.TryGetProperty("error", out var e) ? e.GetString() : null;
                    tcs.TrySetResult(new DebitResult(success, card, txNo, error, msg.Text));
                }
            }
            catch (Exception ex) { _log.LogError(ex, "[Bridge] Mesaj parse hatası"); }
        });

        await ws.Start();

        var payload = JsonSerializer.Serialize(new { type = "debit", amount, requestId, transactionId });
        ws.Send(payload);
        _log.LogInformation("[Bridge] Debit gönderildi: ₺{amount} (tx={tx})", amount, transactionId);

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeoutMs);
        try
        {
            using var reg = cts.Token.Register(() => tcs.TrySetException(new TimeoutException("Debit timeout")));
            return await tcs.Task;
        }
        catch (TimeoutException)
        {
            _log.LogWarning("[Bridge] Debit timeout (₺{amount})", amount);
            return new DebitResult(false, null, null, "timeout", null);
        }
    }

    public async Task<bool> CancelCommandAsync(CancellationToken ct = default)
    {
        try
        {
            var requestId = $"cc_{DateTime.UtcNow.Ticks}";
            using var ws = new WebsocketClient(_url) { ReconnectTimeout = null };
            var tcs = new TaskCompletionSource<bool>();
            ws.MessageReceived.Subscribe(msg =>
            {
                if (msg.Text is null) return;
                if (msg.Text.Contains("cancel-command-result")) tcs.TrySetResult(true);
            });
            await ws.Start();
            ws.Send(JsonSerializer.Serialize(new { type = "cancel-command", requestId }));
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(5000);
            using var reg = cts.Token.Register(() => tcs.TrySetResult(false));
            return await tcs.Task;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Bridge] CancelCommand hatası");
            return false;
        }
    }
}

public record DebitResult(bool Success, string? CardNumber, string? TransactionNumber, string? Error, string? RawJson);
