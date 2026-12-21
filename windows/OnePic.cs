using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;
using Windows.Media.Ocr;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace OnePic;

record Root(string id, string path, string bookmark, bool writable=true, bool preferWrite=true);

class Host : Window {
    static readonly string HomeDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"One Pic");
    static readonly string Data = Path.Combine(HomeDir,"Data");
    static readonly string Store = Path.Combine(Data,"directories.json");
    static readonly string Bin = AppContext.BaseDirectory;
    static readonly UTF8Encoding Utf = new(false);
    readonly WebView2 view = new();
    readonly Process server = new();
    List<Root> roots = new();
    Root? pending;
    bool quitting;

    [STAThread]
    static int Main(string[] args) {
        try {
            if (args.Length == 2 && args[0] == "ocr") return Task.Run(Recognize).GetAwaiter().GetResult();
            if (args.Length == 2 && args[0] == "photo") return Thumbnail(int.Parse(args[1]));
            Directory.CreateDirectory(Data);
            using var single = new FileStream(Path.Combine(Data,"desktop.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
            return new Application().Run(new Host());
        } catch(Exception e) {
            if (args.Length==0) MessageBox.Show("请确认 One Pic 未在运行，且本机应用目录可写。\n"+e.Message,"One Pic");
            return 1;
        }
    }
    static int Thumbnail(int edge) {
        using var input = Console.OpenStandardInput();
        var source = new System.Windows.Media.Imaging.BitmapImage();
        source.BeginInit();
        source.DecodePixelWidth = Math.Clamp(edge,64,2240);
        source.CacheOption = System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
        source.StreamSource = input;
        source.EndInit();
        var encoder = new System.Windows.Media.Imaging.JpegBitmapEncoder {QualityLevel=86};
        encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(source));
        using var output=new MemoryStream();
        encoder.Save(output);
        output.WriteTo(Console.OpenStandardOutput());
        return 0;
    }
    static async Task<int> Recognize() {
        using var input = Console.OpenStandardInput();
        using var bytes = new MemoryStream();
        await input.CopyToAsync(bytes);
        if (bytes.Length>4194304) return 1;
        using var stream = new InMemoryRandomAccessStream();
        using (var writer = new DataWriter(stream)) {
            writer.WriteBytes(bytes.ToArray());
            await writer.StoreAsync();
            writer.DetachStream();
        }
        stream.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(stream);
        using var image = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8,BitmapAlphaMode.Ignore);
        var engine=OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language("zh-Hans")) ?? OcrEngine.TryCreateFromUserProfileLanguages();
        if (engine==null) return 1;
        var result = await engine.RecognizeAsync(image);
        var text = string.Join("\n",result.Lines.Select(line=>line.Text));
        await JsonSerializer.SerializeAsync(Console.OpenStandardOutput(),new {text=text[..Math.Min(text.Length,8192)],confidence=0});
        return 0;
    }
    Host() {
        Title="One Pic"; Width=1180;Height=810;MinWidth=420;MinHeight=480;
        WindowStartupLocation=WindowStartupLocation.CenterScreen;
        Content=view;
        Loaded+=async (_,_)=>{
            try {await Start();}
            catch(Exception e) {MessageBox.Show("启动失败。请检查 Microsoft Edge WebView2 运行时和应用数据目录。\n"+e.Message,"One Pic");Close();}
        };
        Closed+=(_,_)=>{
            quitting=true;
            view.Dispose();
            try {server.StandardInput.Close();if(!server.WaitForExit(5000))server.Kill(true);}catch{}
            server.Dispose();
        };
    }
    void Send(object message) {server.StandardInput.WriteLine(JsonSerializer.Serialize(message));}
    async Task Start() {
        if(File.Exists(Store)) roots=JsonSerializer.Deserialize<List<Root>>(File.ReadAllText(Store))??new();
        var start=new ProcessStartInfo(Path.Combine(Bin,"node.exe"),"--no-warnings runtime/desktop.mjs") {
            WorkingDirectory=Bin,RedirectStandardInput=true,RedirectStandardOutput=true,UseShellExecute=false,
            CreateNoWindow=true,StandardInputEncoding=Utf,StandardOutputEncoding=Utf
        };
        start.Environment["ONEPIC_BIN"]=Bin;
        start.Environment["PATH"]=Bin+";"+Environment.SystemDirectory;
        start.Environment.Remove("NODE_OPTIONS");
        server.StartInfo=start;
        server.Start();
        Send(new {state=Data,roots,offline=Array.Empty<string>()});
        var line=await server.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(45));
        var ready=JsonSerializer.Deserialize<JsonElement>(line??throw new IOException("本地服务未启动"));
        var origin="http://127.0.0.1:"+ready.GetProperty("port").GetInt32();
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(HomeDir,"WebView"));
        await view.EnsureCoreWebView2Async(env);
        var web=view.CoreWebView2;
        web.Settings.AreDevToolsEnabled=false;
        web.Settings.AreHostObjectsAllowed=false;
        web.Settings.IsWebMessageEnabled=false;
        web.NewWindowRequested+=(_,e)=>e.Handled=true;
        web.NavigationStarting+=(_,e)=>e.Cancel=!e.Uri.StartsWith(origin+"/",StringComparison.Ordinal);
        web.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
        web.WebResourceRequested+=(_,e)=>{
            if(!e.Request.Uri.StartsWith(origin+"/",StringComparison.Ordinal)&&!e.Request.Uri.StartsWith("blob:"+origin+"/",StringComparison.Ordinal)&&!e.Request.Uri.StartsWith("data:",StringComparison.Ordinal))
                e.Response=env.CreateWebResourceResponse(null,403,"Forbidden","");
        };
        var cookies=web.CookieManager;
        cookies.DeleteAllCookies();
        var key=cookies.CreateCookie("onepicDesktop",ready.GetProperty("secret").GetString()!,"127.0.0.1","/");
        key.IsHttpOnly=true;key.SameSite=CoreWebView2CookieSameSiteKind.Strict;
        cookies.AddOrUpdateCookie(key);
        web.Navigate(origin+"/");
        _=ReadMessages();
    }
    async Task ReadMessages(){
        try {
            while(!quitting&&await server.StandardOutput.ReadLineAsync() is string line){
                var message=JsonSerializer.Deserialize<JsonElement>(line);
                var action=message.GetProperty("event").GetString();
                if(action=="models"||action=="add"){
                    var picker=new OpenFolderDialog{Title=action=="add"?"选择图库文件夹 · 可写目录默认读写":"选择解压后的模型文件夹"};
                    pending=picker.ShowDialog(this)==true? new Root(Guid.NewGuid().ToString(),picker.FolderName,Convert.ToBase64String(Utf.GetBytes(picker.FolderName))):null;
                    Send(new { @event="selection", folder=pending });
                }else if(action=="remember"||action=="forget"){
                    var id=message.GetProperty("id").GetString();
                    roots.RemoveAll(x=>x.id==id);
                    if(action=="remember"&&pending?.id==id&&pending!=null)roots.Add(pending);
                    File.WriteAllText(Store+".tmp",JsonSerializer.Serialize(roots),Utf);
                    File.Move(Store+".tmp",Store,true);
                    pending=null;
                }
            }
        }catch(Exception){ }
        if(!quitting){MessageBox.Show("本地服务已停止，请重新打开 One Pic。","One Pic");Close();}
    }
}
