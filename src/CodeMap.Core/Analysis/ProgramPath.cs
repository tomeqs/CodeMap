namespace CodeMap.Analysis;

/// <summary>
/// Where a program CodeMap starts by name is installed. Starting it by the bare name is not safe: the name is
/// looked for in the current folder before the PATH (by Windows itself, and by .NET on every system), and the
/// current folder is often the analyzed code, where a file with the program's name may wait.
/// </summary>
public static class ProgramPath
{
    /// <summary>The program's full path, or null when it is in none of the folders of the PATH.</summary>
    public static string? Find(string name) => Find(name, Environment.GetEnvironmentVariable("PATH"));

    /// <summary>The same in the folders of a PATH value; entries that are not full paths (".", "bin") are passed over.</summary>
    internal static string? Find(string name, string? path)
    {
        if (OperatingSystem.IsWindows() && !Path.HasExtension(name)) name += ".exe";
        foreach (var entry in (path ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var directory = entry.Trim().Trim('"');
            if (!Path.IsPathFullyQualified(directory)) continue;
            try
            {
                var candidate = Path.Combine(directory, name);
                if (File.Exists(candidate) && IsProgram(candidate)) return candidate;
            }
            catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException)
            {
                // an entry that is no usable path: the next one
            }
        }

        return null;
    }

    private static bool IsProgram(string file) =>
        OperatingSystem.IsWindows() || (File.GetUnixFileMode(file) & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) != 0;
}
