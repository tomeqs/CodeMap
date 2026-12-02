using System.Diagnostics;

namespace CodeMap.Analysis;

/// <summary>
/// How CodeMap starts git. The folder git runs in is the analyzed code, which may come from anyone, and git obeys
/// that folder's configuration (.git/config): every call is made so that nothing written there starts a program or
/// makes git use the network.
/// </summary>
public static class GitCommand
{
    /// <summary>Options before the git command. Given on the command line, they win over every configuration file.</summary>
    internal static readonly string[] Guard =
    {
        "--no-pager",
        "-c", "core.fsmonitor=", // no file system monitor program (empty turns it off in old and new git alike)
        "-c", "log.showSignature=false", // no signature check: it starts the program the configuration names for it
        "-c", "core.quotepath=off", // paths as they are, not escaped
    };

    /// <summary>Options of <c>git log</c>: no diff or conversion program named by the configuration or by .gitattributes.</summary>
    internal static readonly string[] LogGuard = { "--no-ext-diff", "--no-textconv" };

    /// <summary>Environment of every call.</summary>
    internal static readonly IReadOnlyDictionary<string, string> Environment = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["GIT_TERMINAL_PROMPT"] = "0", // never wait for a password
        ["GIT_OPTIONAL_LOCKS"] = "0", // write nothing into the repository
        ["GIT_NO_LAZY_FETCH"] = "1", // a partial clone downloads nothing on its own
        // The same for git versions that do not know the variable above: this list of allowed transports names
        // none that exists, so a download stops before any program (ssh, a remote helper) is started for it.
        ["GIT_ALLOW_PROTOCOL"] = "none",
    };

    private static readonly Lazy<string?> Located = new(() => ProgramPath.Find("git"));

    /// <summary>The git program as a full path (see <see cref="ProgramPath"/> for why), or null when it is not on the PATH.</summary>
    public static string? Executable => Located.Value;

    /// <summary>
    /// A git call in <paramref name="directory"/>, ready to start, or null when git is not installed.
    /// <paramref name="args"/> are the command and its options; the guards are added here.
    /// </summary>
    internal static ProcessStartInfo? Prepare(string directory, IReadOnlyList<string> args)
    {
        if (Executable is not { } git || args.Count == 0) return null;
        var psi = new ProcessStartInfo(git)
        {
            WorkingDirectory = directory,
            // Its own (empty) stdin: under `codemap mcp` ours is the protocol pipe, and on Windows a child that
            // inherits it blocks at startup until the client writes again (I/O on the pipe is serialized).
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in Arguments(args)) psi.ArgumentList.Add(arg);
        foreach (var (name, value) in Environment) psi.Environment[name] = value;
        return psi;
    }

    /// <summary>The whole command line of a call: the guards, the command, the guards of <c>log</c>, then its options.</summary>
    internal static List<string> Arguments(IReadOnlyList<string> args)
    {
        var all = new List<string>(Guard) { args[0] };
        if (args[0] == "log") all.AddRange(LogGuard);
        all.AddRange(args.Skip(1));
        return all;
    }
}
