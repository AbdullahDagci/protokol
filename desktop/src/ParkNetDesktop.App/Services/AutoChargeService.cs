using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Validatöre ödeme gönderme orchestration'ı. Backend'deki PaymentService.autoCharge'in WPF eşdeğeri.
/// </summary>
public class AutoChargeService
{
    private readonly BridgeClient _bridge;
    private readonly LocalDb _db;
    private readonly ILogger<AutoChargeService> _log;

    public AutoChargeService(BridgeClient bridge, LocalDb db, ILogger<AutoChargeService> log)
    {
        _bridge = bridge;
        _db = db;
        _log = log;
    }

    public async Task<bool> ChargeAsync(VehicleLog vehicleLog, decimal amount, CancellationToken ct = default)
    {
        if (amount <= 0)
        {
            _log.LogInformation("[AutoCharge] {plate} ücretsiz çıkış", vehicleLog.PlateNumber);
            await SaveFreePaymentAsync(vehicleLog);
            return true;
        }

        _log.LogInformation("[AutoCharge] {plate} için ₺{amount} debit başlatılıyor", vehicleLog.PlateNumber, amount);
        var result = await _bridge.DebitAsync(amount, vehicleLog.Id, ct: ct);

        if (result.Success)
        {
            var payment = new Payment
            {
                VehicleLogId = vehicleLog.Id,
                BranchId = vehicleLog.BranchId,
                Amount = amount,
                PaymentMethod = "KENTKART",
                Status = "COMPLETED",
                CardNumber = result.CardNumber,
                TransactionNumber = result.TransactionNumber,
                PaidAt = DateTime.Now,
            };
            await _db.SavePaymentAsync(payment);

            vehicleLog.Status = "EXITED";
            vehicleLog.ExitTime = DateTime.Now;
            vehicleLog.Amount = amount;
            await _db.SaveVehicleLogAsync(vehicleLog);

            _log.LogInformation("[AutoCharge] {plate} ödeme alındı (kart={card})", vehicleLog.PlateNumber, result.CardNumber);
            return true;
        }
        else
        {
            vehicleLog.Status = "PAYMENT_PENDING";
            await _db.SaveVehicleLogAsync(vehicleLog);
            _log.LogWarning("[AutoCharge] {plate} ödeme başarısız: {err}", vehicleLog.PlateNumber, result.Error);
            return false;
        }
    }

    private async Task SaveFreePaymentAsync(VehicleLog vehicleLog)
    {
        var payment = new Payment
        {
            VehicleLogId = vehicleLog.Id,
            BranchId = vehicleLog.BranchId,
            Amount = 0,
            PaymentMethod = "FREE",
            Status = "COMPLETED",
            PaidAt = DateTime.Now,
        };
        await _db.SavePaymentAsync(payment);

        vehicleLog.Status = "EXITED";
        vehicleLog.ExitTime = DateTime.UtcNow;
        vehicleLog.Amount = 0;
        await _db.SaveVehicleLogAsync(vehicleLog);
    }
}
