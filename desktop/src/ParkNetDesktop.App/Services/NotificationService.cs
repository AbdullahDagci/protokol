namespace ParkNetDesktop.Services;

public enum NotificationSeverity { Info, Warning, Error }

public record OperatorNotification(NotificationSeverity Severity, string Title, string Detail, DateTime Timestamp);

/// <summary>
/// Arka plan servisleri (ANPR, kamera, POS) ile UI arasında operatör bildirim köprüsü.
/// Toast gösterimi için yalnızca event yayar; geçmiş tutmaz. Abone (AnprView) UI thread'e kendi marshal eder.
/// Olay arka plan thread'inden tetiklenebilir.
/// </summary>
public class NotificationService
{
    public event EventHandler<OperatorNotification>? Notified;

    public void Notify(NotificationSeverity severity, string title, string detail = "")
        => Notified?.Invoke(this, new OperatorNotification(severity, title, detail, DateTime.Now));

    public void Info(string title, string detail = "") => Notify(NotificationSeverity.Info, title, detail);
    public void Warning(string title, string detail = "") => Notify(NotificationSeverity.Warning, title, detail);
    public void Error(string title, string detail = "") => Notify(NotificationSeverity.Error, title, detail);
}
