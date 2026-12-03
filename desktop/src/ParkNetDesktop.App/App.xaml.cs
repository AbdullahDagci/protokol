using System;
using System.IO;
using System.Windows;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Services;
using ParkNetDesktop.Services.Pos;
using ParkNetDesktop.ViewModels;
using ParkNetDesktop.Views;
using LoginWindow = ParkNetDesktop.Views.LoginWindow;
using Serilog;
using Velopack;

namespace ParkNetDesktop;

public partial class App : Application
{
    public static IHost? Host { get; private set; }

    public static T GetService<T>() where T : class
        => Host?.Services.GetService(typeof(T)) as T
           ?? throw new InvalidOperationException($"Service {typeof(T).Name} kayıtlı değil");

    /// <summary>
    /// Giriş noktası — WPF yerine biz yönetiyoruz (StartupObject=App). Velopack hook'ları
    /// (install/update/uninstall/firstrun) İLK satırda işlenir; hook modunda VelopackApp.Run() süreci
    /// hızlıca kapatır, normal modda akış App'e devam eder.
    /// </summary>
    [STAThread]
    private static void Main(string[] args)
    {
        VelopackApp.Build().Run();
        var app = new App();
        app.InitializeComponent();
        app.Run();
    }

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var dataDir = Path.Combine(appData, "ParkNetDesktop");
        Directory.CreateDirectory(dataDir);
        Directory.CreateDirectory(Path.Combine(dataDir, "logs"));

        // Site config'i kullanıcı klasöründe tut (update-safe): Velopack güncellemesi kurulum klasörünü
        // tümüyle değiştirir; appsettings.json orada kalırsa her update'te sıfırlanır. %APPDATA%'da
        // tutulunca güncellemede korunur. İlk açılışta (yoksa) bundle'daki varsayılandan seed edilir.
        var userConfig = Path.Combine(dataDir, "appsettings.json");
        if (!File.Exists(userConfig))
        {
            var bundled = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
            try { if (File.Exists(bundled)) File.Copy(bundled, userConfig); } catch { }
        }

        // Kayıtlı tema rengini uygula (Application.Resources hazır)
        ThemeService.Init();

        Log.Logger = new LoggerConfiguration()
            .MinimumLevel.Information()
            .WriteTo.Console()
            .WriteTo.File(Path.Combine(dataDir, "logs", "parknet-.log"),
                rollingInterval: RollingInterval.Day,
                retainedFileCountLimit: 14)
            .CreateLogger();

        // Global hata yakalayıcılar — exception'lar Serilog'a + kullanıcıya görünür
        DispatcherUnhandledException += (s, ev) =>
        {
            Log.Error(ev.Exception, "[UI] Unhandled exception");
            System.Windows.MessageBox.Show(
                $"{ev.Exception.GetType().Name}: {ev.Exception.Message}\n\n{ev.Exception.StackTrace?.Split('\n').FirstOrDefault()?.Trim()}",
                "Hata yakalandı", System.Windows.MessageBoxButton.OK, System.Windows.MessageBoxImage.Error);
            ev.Handled = true;
        };
        AppDomain.CurrentDomain.UnhandledException += (s, ev) =>
        {
            if (ev.ExceptionObject is Exception exc) Log.Fatal(exc, "[AppDomain] Unhandled exception");
        };
        System.Threading.Tasks.TaskScheduler.UnobservedTaskException += (s, ev) =>
        {
            Log.Error(ev.Exception, "[Task] Unobserved exception");
            ev.SetObserved();
        };

        // Eski sürümlerden kalan config varsayılanlarını taşı (logger hazır olduktan sonra, Host okumadan önce)
        MigrateUserConfig(userConfig);

        Host = Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder()
            .ConfigureAppConfiguration((ctx, cfg) =>
            {
                // Kurulum klasöründen DEĞİL kullanıcı klasöründen oku (Velopack update-safe).
                cfg.AddJsonFile(userConfig, optional: false, reloadOnChange: true);
            })
            .ConfigureServices((ctx, services) =>
            {
                ConfigureServices(ctx.Configuration, services);
            })
            .UseSerilog()
            .Build();

        await Host.StartAsync();

        // İlk kurulumda lokal seed (admin + şube) — internet hiç olmasa bile çalışır
        try
        {
            var db = GetService<LocalDb>();
            // Seed admin bilgileri appsettings'ten ayarlanabilir (yoksa varsayılan). Sadece users_local boşken oluşturulur.
            var cfg = GetService<Microsoft.Extensions.Configuration.IConfiguration>();
            var seedEmail = cfg["SeedAdmin:Email"]?.Trim() is { Length: > 0 } se ? se : "admin@parknet.local";
            var seedPass  = cfg["SeedAdmin:Password"]?.Trim() is { Length: > 0 } sp ? sp : "admin123";
            var seedName  = cfg["SeedAdmin:Name"]?.Trim() is { Length: > 0 } sn ? sn : "Yerel Admin";
            await db.EnsureSeedAdminAsync(seedEmail, seedPass, seedName);
            // Şube seed'i kaldırıldı — şube tanımı appsettings.json "Branches" bölümünden gelir (BranchContext)
        }
        catch (Exception ex) { Log.Warning(ex, "[Startup] Seed hatası"); }

        // Önce login penceresi
        var login = GetService<LoginWindow>();
        var ok = login.ShowDialog();
        if (ok != true)
        {
            Shutdown();
            return;
        }

        var main = GetService<MainWindow>();
        MainWindow = main;
        ShutdownMode = ShutdownMode.OnMainWindowClose;
        main.Show();

        // Arka planda otomatik güncelleme kontrolü (yeni sürümü indirir; kapanışta uygulanır) — operasyonu bölmez.
        _ = GetService<UpdateService>().CheckAndDownloadAsync();
    }

    /// <summary>
    /// %APPDATA%'daki kullanıcı config'i ilk kurulumda seed edilir ve sonrasında güncellemelerle
    /// DEĞİŞMEZ — eski sürüm varsayılanları burada bir kez yeni değere taşınır.
    /// Kullanıcının bilinçli girdiği farklı değerlere dokunulmaz.
    /// </summary>
    private static void MigrateUserConfig(string userConfig)
    {
        try
        {
            var text = File.ReadAllText(userConfig);
            var root = System.Text.Json.Nodes.JsonNode.Parse(text) as System.Text.Json.Nodes.JsonObject;
            if (root?["Sync"] is not System.Text.Json.Nodes.JsonObject sync) return;

            // Eski push cron varsayılanları ("gece 23:00" ve "saatte bir") → her dakika
            var cron = sync["TransactionPushCron"]?.GetValue<string>()?.Trim();
            if (cron is "0 23 * * *" or "0 * * * *")
            {
                sync["TransactionPushCron"] = "* * * * *";
                File.WriteAllText(userConfig, root.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
                Log.Information("[Startup] Config migration: TransactionPushCron '{old}' -> '* * * * *'", cron);
            }
        }
        catch (Exception ex) { Log.Warning(ex, "[Startup] Config migration hatası"); }
    }

    private static void ConfigureServices(IConfiguration config, IServiceCollection services)
    {
        services.AddSingleton(config);

        // Core services
        services.AddSingleton<BranchContext>();
        services.AddSingleton<GateContext>();
        services.AddSingleton<AppSettingsService>();
        services.AddSingleton<LocalDb>();
        services.AddSingleton<ApiClient>();
        services.AddSingleton<AuthService>();
        services.AddSingleton<SyncService>();
        services.AddSingleton<HikvisionCallbackServer>();
        services.AddSingleton<HikvisionAlertStreamClient>();
        services.AddSingleton<BridgeClient>();
        services.AddSingleton<AutoChargeService>();
        services.AddSingleton<NotificationService>();
        services.AddSingleton<UpdateService>();
        services.AddSingleton<CameraService>();
        services.AddSingleton<PricingCalculator>();
        services.AddSingleton<AnprEventProcessor>();
        services.AddHostedService<CronScheduler>();

        // POS terminal (Driver config'e göre Mock veya Halkbank)
        var driver = (config["Pos:Driver"] ?? "Mock").Trim();
        if (driver.Equals("Halkbank", StringComparison.OrdinalIgnoreCase))
            services.AddSingleton<IPosTerminal, HalkbankMove5000Terminal>();
        else if (driver.Equals("Pavo", StringComparison.OrdinalIgnoreCase))
            services.AddSingleton<IPosTerminal, PavoTerminal>();
        else
            services.AddSingleton<IPosTerminal, MockPosTerminal>();

        // ViewModels
        services.AddTransient<MainViewModel>();
        services.AddTransient<AnprViewModel>();
        services.AddTransient<LoginViewModel>();
        services.AddTransient<SubscribersViewModel>();
        services.AddTransient<FreePlatesViewModel>();
        services.AddTransient<TariffsViewModel>();
        services.AddTransient<ControlCenterViewModel>();
        services.AddTransient<BlacklistViewModel>();

        // Views
        services.AddTransient<MainWindow>();
        services.AddTransient<LoginWindow>();
    }

    protected override async void OnExit(ExitEventArgs e)
    {
        // İndirilen güncelleme varsa kapanışta uygula (Host durdurulmadan önce — servis hâlâ erişilebilir).
        try { GetService<UpdateService>().ApplyPendingOnExit(); } catch { }

        if (Host is not null)
        {
            await Host.StopAsync(TimeSpan.FromSeconds(5));
            Host.Dispose();
        }
        Log.CloseAndFlush();
        base.OnExit(e);
    }
}
