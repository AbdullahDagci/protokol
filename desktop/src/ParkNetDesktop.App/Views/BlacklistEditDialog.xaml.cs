using System.Text.RegularExpressions;
using System.Windows;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

public partial class BlacklistEditDialog : Window
{
    /// <summary>Kaydet sonrası dolu (DialogResult==true ise geçerli).</summary>
    public BlacklistLocal Result { get; private set; }

    public BlacklistEditDialog(BlacklistLocal? existing = null)
    {
        InitializeComponent();
        Result = existing is null
            ? new BlacklistLocal()
            : new BlacklistLocal
            {
                Id = existing.Id,
                PlateNumber = existing.PlateNumber,
                Reason = existing.Reason,
                Notes = existing.Notes,
            };

        HeaderText.Text = existing is null ? "Kara Listeye Ekle" : "Kara Liste Düzenle";
        PlateBox.Text = Result.PlateNumber;
        ReasonBox.Text = Result.Reason;
        NotesBox.Text = Result.Notes ?? "";

        Loaded += (_, _) => PlateBox.Focus();
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var plate = Regex.Replace(PlateBox.Text ?? "", "[^A-Za-z0-9]", "").ToUpperInvariant();
        if (plate.Length < 5) { ShowError("Geçerli bir plaka girin (en az 5 karakter)"); return; }

        var reason = (ReasonBox.Text ?? "").Trim();
        if (reason.Length == 0) { ShowError("Sebep zorunlu"); return; }

        Result.PlateNumber = plate;
        Result.Reason = reason;
        Result.Notes = string.IsNullOrWhiteSpace(NotesBox.Text) ? null : NotesBox.Text.Trim();
        DialogResult = true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void ShowError(string msg)
    {
        ErrorText.Text = msg;
        ErrorText.Visibility = Visibility.Visible;
    }
}
