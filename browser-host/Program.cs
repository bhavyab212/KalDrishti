using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

static class Program
{
    const int MaxRequest = 24 * 1024 * 1024;
    const int MaxReply = 256 * 1024;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer {
        MaxJsonLength = MaxRequest, RecursionLimit = 24
    };

    static void Main(string[] args)
    {
        try
        {
            var home = AppDomain.CurrentDomain.BaseDirectory;
            var config = Json.Deserialize<Dictionary<string, object>>(
                File.ReadAllText(Path.Combine(home, "com.kaldrishti.images.json")));
            var origins = (System.Collections.ArrayList)config["allowed_origins"];
            if (args.Length == 0 || !origins.Contains(args[0])) return;

            using (var input = new BinaryReader(Console.OpenStandardInput()))
            using (var output = new BinaryWriter(Console.OpenStandardOutput()))
            {
                try
                {
                    int length = input.ReadInt32();
                    if (length <= 0 || length > MaxRequest) throw new InvalidDataException();
                    byte[] bytes = input.ReadBytes(length);
                    if (bytes.Length != length) throw new EndOfStreamException();
                    string response = Handle(home, Encoding.UTF8.GetString(bytes));
                    Write(output, response);
                }
                catch (Exception) { Write(output, "{\"ok\":false,\"error\":\"KalDrishti could not process the browser request.\"}"); }
            }
        }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name); }
    }

    static void Write(BinaryWriter output, string response)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(response);
        if (bytes.Length > MaxReply) throw new InvalidDataException();
        output.Write(bytes.Length);
        output.Write(bytes);
        output.Flush();
    }

    static string Handle(string home, string raw)
    {
        var message = Json.Deserialize<Dictionary<string, object>>(raw);
        if (!Object.Equals(message["version"], 1)) throw new InvalidDataException();
        string action = message["action"] as string;
        string appData = Environment.GetEnvironmentVariable("KALDRISHTI_DATA_DIR")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "KalDrishti-Rebuild");
        string inbox = Path.Combine(appData, "browser-images");
        Directory.CreateDirectory(inbox);

        if (action == "ping")
        {
            File.SetLastWriteTimeUtc(EnsureMarker(Path.Combine(inbox, "browser.touch")), DateTime.UtcNow);
            bool connected = DateTime.UtcNow - File.GetLastWriteTimeUtc(Path.Combine(inbox, "desktop.touch")) < TimeSpan.FromSeconds(90);
            return connected ? "{\"ok\":true,\"connected\":true}" : "{\"ok\":true,\"connected\":false}";
        }

        Guid id;
        if (!Guid.TryParseExact(message["id"] as string, "D", out id) || id == Guid.Empty) throw new InvalidDataException();
        string name = id.ToString("D");
        string request = Path.Combine(inbox, name + ".request.json");
        string reply = Path.Combine(inbox, name + ".result.json");
        if (action == "status")
        {
            if (!File.Exists(reply)) return "{\"ok\":true,\"state\":\"pending\"}";
            using (var file = File.Open(reply, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(file)) return reader.ReadToEnd();
        }
        if (action != "submit" && action != "open") throw new InvalidDataException();
        if (action == "open" && !File.Exists(reply)) throw new InvalidDataException();

        if (action == "submit" && !File.Exists(reply) && !File.Exists(request))
        {
            string temp = request + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, raw, new UTF8Encoding(false));
                try { File.Move(temp, request); }
                catch (IOException) { if (!File.Exists(request) && !File.Exists(reply)) throw; }
            }
            finally { File.Delete(temp); }
        }
        if (action == "open" || !File.Exists(reply))
        {
            string app = Path.Combine(home, "KalDrishti.exe");
            Process.Start(new ProcessStartInfo(app, (action == "open" ? "--browser-open " : "--browser-submit ") + name)
                { UseShellExecute = false, WorkingDirectory = home });
        }
        return "{\"ok\":true,\"state\":\"pending\"}";
    }

    static string EnsureMarker(string file)
    {
        using (File.Open(file, FileMode.OpenOrCreate, FileAccess.Write, FileShare.ReadWrite)) {}
        return file;
    }
}
