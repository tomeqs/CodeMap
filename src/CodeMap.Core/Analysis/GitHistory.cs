using System.Diagnostics;
using System.Globalization;

namespace CodeMap.Analysis;

/// <summary>Per-file change statistics read from <c>git log --numstat</c>.</summary>
public sealed class GitHistory
{
    public sealed class FileStats
    {
        public int Commits { get; set; }

        /// <summary>Which commits (by their position in the log) touched the file: a type over several files counts each once.</summary>
        public HashSet<int> CommitIndexes { get; } = new();

        public int Churn { get; set; }
        public HashSet<string> Authors { get; } = new(StringComparer.OrdinalIgnoreCase);
        public long LastCommitUnix { get; set; }
    }

    /// <summary>
    /// How file paths compare: as the file system does where that is known (Windows ignores case). The paths are those
    /// git prints, relative to the analyzed folder: nothing depends on how the folder itself was spelled (a drive
    /// letter in another case, a symbolic link on the way), which made every file a stranger to its own history.
    /// </summary>
    public static StringComparer PathComparer { get; } = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    /// <summary>A file's path as the history has it: relative to the analyzed folder, with forward slashes.</summary>
    public static string Key(string relativePath)
    {
        var path = relativePath.Replace('\\', '/');
        while (path.StartsWith("./", StringComparison.Ordinal)) path = path[2..];
        return path;
    }

    /// <summary>Statistics per file, by <see cref="Key"/>.</summary>
    public Dictionary<string, FileStats> Files { get; } = new(PathComparer);
    public string? Branch { get; private set; }
    public string? Head { get; private set; }
    public int CommitCount { get; private set; }

    /// <summary>A shallow clone (<c>git clone --depth</c>): the history ends early, so its metrics see only part of it.</summary>
    public bool Shallow { get; private set; }

    /// <summary>Files touched by each commit (by <see cref="Key"/>), newest first. Used for change coupling.</summary>
    public List<string[]> Commits { get; } = new();

    /// <summary>
    /// False when git could not count the changed lines (a partial clone, whose file contents CodeMap does not let
    /// git download): commits, authors and dates are there, <see cref="FileStats.Churn"/> is not.
    /// </summary>
    public bool ChurnKnown { get; private set; } = true;

    /// <summary>What the map should say about a history that was read in part or not at all; null when all is well.</summary>
    public string? Warning { get; private set; }

    /// <summary>Returns null when <paramref name="directory"/> is not inside a git work tree or git is missing.</summary>
    public static GitHistory? Read(string directory, string? since, int maxCommits, Action<string>? log = null)
    {
        var top = Run(directory, out _, "rev-parse", "--show-toplevel")?.Trim();
        if (string.IsNullOrEmpty(top)) return null;

        var history = new GitHistory
        {
            Branch = Run(directory, out _, "rev-parse", "--abbrev-ref", "HEAD")?.Trim(),
            Head = Run(directory, out _, "rev-parse", "HEAD")?.Trim(),
            Shallow = Run(directory, out _, "rev-parse", "--is-shallow-repository")?.Trim() == "true",
        };

        string[] Log(string files)
        {
            var args = new List<string>
            {
                // --relative: paths as seen from the analyzed folder (the way the map's locations are written).
                "log", "--no-merges", "--no-renames", files, "--relative",
                "--format=@@%H\t%an\t%at", "-n", maxCommits.ToString(CultureInfo.InvariantCulture),
            };
            if (!string.IsNullOrWhiteSpace(since)) args.Add("--since=" + since);
            args.Add("--");
            args.Add(".");
            return args.ToArray();
        }

        var output = Run(directory, out var error, Log("--numstat"));
        if (output == null)
        {
            // A repository without a commit has no HEAD, and no history to miss.
            if (string.IsNullOrEmpty(history.Head)) return history;

            // Counting lines needs the contents of the files; their names need only the commits. A partial clone
            // (git clone --filter=blob:none) has the second without the first, and git may not download here.
            output = Run(directory, out var second, Log("--name-only"));
            if (output == null)
            {
                history.Warning = $"The git history could not be read ({Reason(second ?? error)}): churn, hotspots and change coupling are left out.";
                return history;
            }

            history.ChurnKnown = false;
            history.Warning = "git could not count the changed lines: this is a partial clone (as git clone --filter=blob:none makes), and CodeMap does not let git download the missing file contents. "
                + "Churn is left out; commits, authors, age, hotspots and change coupling are read from the history as usual.";
        }

        string? author = null;
        long timestamp = 0;
        var commitFiles = new List<string>();

        void EndCommit()
        {
            if (commitFiles.Count > 0) history.Commits.Add(commitFiles.ToArray());
            commitFiles.Clear();
        }

        foreach (var line in output.Split('\n'))
        {
            if (line.StartsWith("@@", StringComparison.Ordinal))
            {
                EndCommit();
                var parts = line[2..].Split('\t');
                author = parts.Length > 1 ? parts[1] : null;
                timestamp = parts.Length > 2 && long.TryParse(parts[2], out var t) ? t : 0;
                history.CommitCount++;
                continue;
            }

            // --numstat: "added<tab>deleted<tab>path"; --name-only: the path alone.
            var columns = history.ChurnKnown ? line.Split('\t') : new[] { "", "", line };
            if (columns.Length < 3 || columns[2].Trim().Length == 0) continue;
            var path = Key(columns[2].Trim());
            commitFiles.Add(path);
            if (!history.Files.TryGetValue(path, out var stats)) history.Files[path] = stats = new FileStats();
            stats.Commits++;
            stats.CommitIndexes.Add(history.CommitCount);
            if (int.TryParse(columns[0], out var added)) stats.Churn += added;
            if (int.TryParse(columns[1], out var deleted)) stats.Churn += deleted;
            if (author != null) stats.Authors.Add(author);
            stats.LastCommitUnix = Math.Max(stats.LastCommitUnix, timestamp);
        }

        EndCommit();
        log?.Invoke($"git: {history.CommitCount} commits, {history.Files.Count} files" + (history.ChurnKnown ? "" : " (without line counts)"));
        return history;
    }

    /// <summary>What git said when it failed: the last line it wrote, shortened.</summary>
    private static string Reason(string? error)
    {
        var line = (error ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).LastOrDefault() ?? "";
        if (line.Length == 0) return "git log failed";
        return "git log: " + (line.Length > 200 ? line[..200] + "…" : line);
    }

    /// <summary>The output of a git command run in <paramref name="directory"/>, or null when it failed (<paramref name="error"/> has what it wrote then).</summary>
    private static string? Run(string directory, out string? error, params string[] args)
    {
        error = null;
        try
        {
            if (GitCommand.Prepare(directory, args) is not { } psi) return null;
            using var process = Process.Start(psi);
            if (process == null) return null;
            process.StandardInput.Close();
            var stdout = process.StandardOutput.ReadToEndAsync();
            var stderr = process.StandardError.ReadToEndAsync();
            process.WaitForExit();
            if (process.ExitCode == 0) return stdout.Result;
            error = stderr.Result;
            return null;
        }
        catch
        {
            return null;
        }
    }
}
