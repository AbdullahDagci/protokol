using CommunityToolkit.Mvvm.ComponentModel;
using Microsoft.Extensions.Configuration;

namespace ParkNetDesktop.ViewModels;

public partial class MainViewModel : ObservableObject
{
    [ObservableProperty]
    private string branchName;

    public MainViewModel(IConfiguration config)
    {
        branchName = config["Branch:Name"] ?? "Şube";
    }
}
