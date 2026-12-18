using System.Diagnostics;
using CodeMap.Analysis;
using CodeMap.Languages;
using CodeMap.Model;
using CodeMap.Pipeline;

namespace CodeMap.Tests;

/// <summary>
/// git runs in the analyzed folder and obeys that folder's configuration. These tests hold what keeps the folder
/// from deciding which programs run: the options and environment of every call, the path git is started by, and
/// what a repository that needs a download gets instead.
/// </summary>
public class GitSafetyTests
{
    [Fact]
    public void Every_git_call_puts_the_guards_before_the_command()
    {
        var log = GitCommand.Arguments(new[] { "log", "--numstat", "--", "." });
        var command = log.IndexOf("log");

        // Options given with -c on the command line win over the repository's configuration.
        Assert.Equal(new[] { "--no-pager", "-c", "core.fsmonitor=", "-c", "log.showSignature=false", "-c", "core.quotepath=off" }, log.Take(command));
        Assert.Equal(new[] { "--no-ext-diff", "--no-textconv", "--numstat", "--", "." }, log.Skip(command + 1));

        var revParse = GitCommand.Arguments(new[] { "rev-parse", "HEAD" });
        Assert.Equal(log.Take(command), revParse.Take(revParse.IndexOf("rev-parse")));
        Assert.Equal(new[] { "HEAD" }, revParse.Skip(revParse.IndexOf("rev-parse") + 1)); // the diff options are log's own
    }

    [Fact]
    public void Git_is_started_by_its_full_path_and_may_not_download_or_ask()
    {
        using var ws = new TestWorkspace();
        var psi = GitCommand.Prepare(ws.Root, new[] { "rev-parse", "HEAD" });
        Assert.NotNull(psi);

        // A bare "git" would be looked for in the current folder first, and that is often the analyzed one.
        Assert.True(Path.IsPathFullyQualified(psi.FileName), psi.FileName);
        Assert.Equal(GitCommand.Executable, psi.FileName);
        Assert.Equal(ws.Root, psi.WorkingDirectory);
        Assert.False(psi.UseShellExecute);

        Assert.Equal("0", psi.Environment["GIT_TERMINAL_PROMPT"]);
        Assert.Equal("0", psi.Environment["GIT_OPTIONAL_LOCKS"]);
        Assert.Equal("1", psi.Environment["GIT_NO_LAZY_FETCH"]);
        Assert.Equal("none", psi.Environment["GIT_ALLOW_PROTOCOL"]); // a list of allowed transports that names none
    }

    [Fact]
    public void A_program_is_not_taken_from_a_relative_entry_of_the_PATH()
    {
        using var ws = new TestWorkspace();
        var file = OperatingSystem.IsWindows() ? "git.exe" : "git";
        string Program(string folder, bool executable = true)
        {
            var path = Path.Combine(ws.Root, folder, file);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, "");
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(path, executable ? UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute : UnixFileMode.UserRead | UnixFileMode.UserWrite);
            return path;
        }

        var installed = Program("installed");
        var separator = Path.PathSeparator;
        var folder = Path.Combine(ws.Root, "installed");

        Assert.Equal(installed, ProgramPath.Find("git", $"{Path.Combine(ws.Root, "missing")}{separator}{folder}"));
        Assert.Equal(installed, ProgramPath.Find("git", $".{separator}bin{separator}{separator}\"{folder}\""));
        Assert.Null(ProgramPath.Find("git", $".{separator}bin{separator}installed")); // "." is whatever folder the process is in
        Assert.Null(ProgramPath.Find("hg", folder));
        Assert.Null(ProgramPath.Find("git", ""));
        Assert.Null(ProgramPath.Find("git", null));

        if (!OperatingSystem.IsWindows())
        {
            Program("data", executable: false); // a file named git that is no program
            Assert.Equal(installed, ProgramPath.Find("git", $"{Path.Combine(ws.Root, "data")}{separator}{folder}"));
        }
    }

    [Fact]
    public void The_guards_win_over_what_the_repository_configures()
    {
        using var ws = new TestWorkspace().Git("init", "-q");
        ws.Git("config", "log.showSignature", "true").Git("config", "core.quotepath", "true");

        // git itself says which value is in force for a call made the way CodeMap makes it.
        Assert.Equal("false", Output(ws, "config", "--get", "log.showSignature"));
        Assert.Equal("off", Output(ws, "config", "--get", "core.quotepath"));
        Assert.Equal("", Output(ws, "config", "--get", "core.fsmonitor"));
    }

    [Fact]
    public void A_partial_clone_keeps_its_history_but_downloads_nothing()
    {
        using var origin = Origin();
        using var clone = new TestWorkspace().Git("clone", "-q", "--filter=blob:none", "file://" + origin.Root, ".");
        var packs = Packs(clone);

        var graph = clone.Analyze(options: new AnalyzerOptions());

        // Commits, authors, age and change coupling need the commits only, and those are here.
        Assert.Equal(3, graph.Source.Git!.CommitsAnalyzed);
        var price = graph.Node("T:App.Price");
        Assert.Equal(3, price.Metric("commits"));
        Assert.Equal(1, price.Metric("authors"));
        Assert.True(price.Metrics!.ContainsKey("ageDays"));
        Assert.Contains(graph.Analysis.ChangeCoupling, c => (c.Source, c.Target) == ("T:App.Invoice", "T:App.Price") && c.SharedCommits == 3);

        // Counting lines needs the old contents of the files, which a blobless clone would have to download.
        Assert.False(price.Metrics.ContainsKey("churn"));
        Assert.Single(graph.Analysis.Warnings, w => w.StartsWith("git could not count the changed lines: this is a partial clone", StringComparison.Ordinal));
        Assert.Equal(packs, Packs(clone));

        // The line is written when the history is read: a map made again from the saved one has it once, as before.
        var again = GraphPipeline.Derive(RawGraph.FromDerived(graph.Clone(), LanguageRegistry.BuiltIn));
        Assert.Single(again.Analysis.Warnings, w => w.StartsWith("git could not count the changed lines", StringComparison.Ordinal));
        Assert.Equal(3, again.Node("T:App.Price").Metric("commits"));
        Assert.False(again.Node("T:App.Price").Metrics!.ContainsKey("churn"));
    }

    [Fact]
    public void A_history_that_cannot_be_read_without_a_download_is_reported_and_the_map_is_still_made()
    {
        using var origin = Origin();
        using var clone = new TestWorkspace().Git("clone", "-q", "--filter=tree:0", "file://" + origin.Root, ".");
        var packs = Packs(clone);

        var graph = clone.Analyze(options: new AnalyzerOptions());

        Assert.NotNull(graph.Node("T:App.Price"));
        Assert.Null(graph.Source.Git);
        Assert.Single(graph.Analysis.Warnings, w => w.StartsWith("The git history could not be read (git log: ", StringComparison.Ordinal)
            && w.EndsWith("churn, hotspots and change coupling are left out.", StringComparison.Ordinal));
        Assert.Equal(packs, Packs(clone));
    }

    [Fact]
    public void A_full_clone_has_its_churn_and_no_warning()
    {
        using var origin = Origin();
        using var clone = new TestWorkspace().Git("clone", "-q", "file://" + origin.Root, ".");

        var graph = clone.Analyze(options: new AnalyzerOptions());

        Assert.Equal(3, graph.Node("T:App.Price").Metric("commits"));
        Assert.Equal(6, graph.Node("T:App.Price").Metric("churn")); // two lines added, then one of them changed twice
        Assert.DoesNotContain(graph.Analysis.Warnings, w => w.Contains("git", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void A_repository_without_a_commit_has_no_git_data_and_no_warning()
    {
        using var ws = new TestWorkspace().Project("App").File("App/Price.cs", "namespace App; public class Price { }").Git("init", "-q");

        var graph = ws.Analyze(options: new AnalyzerOptions());

        Assert.NotNull(graph.Node("T:App.Price"));
        Assert.Null(graph.Source.Git);
        Assert.DoesNotContain(graph.Analysis.Warnings, w => w.Contains("git", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>A repository other clones can filter, with three commits that each change both files.</summary>
    private static TestWorkspace Origin()
    {
        var origin = new TestWorkspace().Project("App").Git("init", "-q").Git("config", "uploadpack.allowFilter", "true");
        string Version(string type, int v) => $"namespace App;\npublic class {type} {{ public int V{v} => {v}; }}\n";
        for (var v = 1; v <= 3; v++) origin.Commit($"change {v}", ("App/Price.cs", Version("Price", v)), ("App/Invoice.cs", Version("Invoice", v)));
        return origin;
    }

    /// <summary>The pack files of a repository: a download adds one.</summary>
    private static string[] Packs(TestWorkspace ws) =>
        Directory.GetFiles(Path.Combine(ws.Root, ".git", "objects", "pack")).Select(Path.GetFileName).OrderBy(f => f, StringComparer.Ordinal).ToArray()!;

    /// <summary>What a git command prints when it is started the way CodeMap starts git.</summary>
    private static string Output(TestWorkspace ws, params string[] args)
    {
        using var process = Process.Start(GitCommand.Prepare(ws.Root, args)!)!;
        process.StandardInput.Close();
        var output = process.StandardOutput.ReadToEnd();
        process.StandardError.ReadToEnd();
        process.WaitForExit();
        return output.Trim();
    }
}
