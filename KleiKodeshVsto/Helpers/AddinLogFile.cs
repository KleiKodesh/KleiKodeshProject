using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

namespace KleiKodesh.Helpers
{
    /// <summary>
    /// A log file in the "logs" folder beside the add-in, capped at 1 MB (the older part goes to one ".old.log").
    /// Each line has a timestamp and the thread id. Never throws.
    /// </summary>
    public static class AddinLogFile
    {
        const long LogMax = 1024 * 1024;
        static readonly object LogLock = new object();

        public static void Append(string name, string text)
        {
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " [" + Thread.CurrentThread.ManagedThreadId + "] " + text;
            Debug.WriteLine("[" + name + "] " + line);
            try
            {
                lock (LogLock)
                {
                    string dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs");
                    Directory.CreateDirectory(dir);
                    string file = Path.Combine(dir, name + ".log");
                    var info = new FileInfo(file);
                    if (info.Exists && info.Length > LogMax)
                    {
                        string old = Path.Combine(dir, name + ".old.log");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(file, old);
                    }
                    File.AppendAllText(file, line + Environment.NewLine);
                }
            }
            catch (Exception ex) { Debug.WriteLine("[" + name + "] log file not written: " + ex); }
        }
    }
}
