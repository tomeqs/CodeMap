using System.Diagnostics;
using CodeMap.Analysis;
using CodeMap.Languages;
using CodeMap.Model;

namespace CodeMap.Pipeline;

/// <summary>
/// One analysis from start to finish: picks the languages for the input, lets each of them read its code,
/// merges what they found into one graph and derives everything that does not depend on the language.
/// </summary>
public static class GraphPipeline
{
    public static CodeGraph Run(string path, AnalyzerOptions? options, LanguageRegistry registry, CancellationToken ct = default)
    {
        options ??= new AnalyzerOptions();
        var stopwatch = Stopwatch.StartNew();
        var raw = BuildRaw(path, options, registry, ct);
        var graph = DeriveInPlace(raw, raw.Graph, new DeriveOptions());
        (options.Log ?? (_ => { }))($"Analysis finished in {stopwatch.Elapsed.TotalSeconds:0.0}s: {graph.Nodes.Count} nodes, {graph.Edges.Count} edges");
        return graph;
    }

    /// <summary>
    /// Reads the code with every language found for the input and merges what they found into one raw graph; the git
    /// history is read here too, once. <see cref="Derive"/> makes the finished map from it.
    /// </summary>
    public static RawGraph BuildRaw(string path, AnalyzerOptions? options, LanguageRegistry registry, CancellationToken ct = default)
    {
        options ??= new AnalyzerOptions();
        var log = options.Log ?? (_ => { });

        var languages = Select(path, registry, ct);
        var fragments = new List<(ILanguageAnalyzer Language, CodeGraph Graph)>();
        var failures = new List<string>();
        foreach (var language in languages)
        {
            ct.ThrowIfCancellationRequested();
            if (languages.Count == 1)
            {
                fragments.Add((language, language.Analyze(path, options, ct)));
                continue;
            }

            // In a folder with several languages, one that fails leaves the others' map.
            try
            {
                fragments.Add((language, language.Analyze(path, options, ct)));
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                failures.Add($"{language.Info.Name} was not analyzed: {ex.Message}");
                log($"{language.Info.Name} was not analyzed: {ex.Message}");
            }
        }

        if (fragments.Count == 0) throw new InvalidOperationException(string.Join(Environment.NewLine, failures));

        foreach (var (language, fragment) in fragments)
        {
            foreach (var node in fragment.Nodes.Where(n => n.Kind is NodeKinds.Project or NodeKinds.Package)) node.Language ??= language.Info.Id;
        }

        var graph = fragments.Count == 1 ? fragments[0].Graph : GraphMerger.Merge(Path.GetFullPath(path), fragments.Select(f => f.Graph).ToList());
        graph.Analysis.Warnings.AddRange(failures);
        graph.Source.Languages = fragments.Select(f => f.Language.Info.Summary()).ToList();

        var languageOfProject = new Dictionary<string, LanguageInfo>(StringComparer.Ordinal);
        foreach (var (language, fragment) in fragments)
        {
            foreach (var node in fragment.Nodes.Where(n => n.Kind == NodeKinds.Project)) languageOfProject.TryAdd(node.Id, language.Info);
        }

        if (!options.CodeChecks) graph.Analysis.Diagnostics = null;
        else
        {
            graph.Analysis.Diagnostics = CodeDiagnostics.Sorted(graph.Analysis.Diagnostics ?? new List<CodeDiagnostic>());
            CodeDiagnostics.Place(graph);
        }

        // An empty map is a result too (a project file that lists no sources, a folder with a manifest and no code),
        // but one that should not pass for a map of the code.
        if (!graph.Nodes.Any(n => NodeLevels.IsType(n) && !n.External))
        {
            graph.Analysis.Warnings.Add($"The map is empty: no code was found in {Path.GetFileName(Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))}.");
        }

        ct.ThrowIfCancellationRequested();
        var history = options.Git ? GitEnrichment.Read(graph, options, log) : null;
        return new RawGraph(graph, languageOfProject, options, history, carriedGit: null);
    }

    /// <summary>
    /// The finished map of a raw graph: metrics, cycles, unused code, rankings, layers, DI, git data and counts, the
    /// same for every language. Works on a copy: <paramref name="raw"/> stays as it is and can be derived again.
    /// </summary>
    public static CodeGraph Derive(RawGraph raw, DeriveOptions? options = null) => DeriveInPlace(raw, raw.Graph.Clone(), options ?? new DeriveOptions());

    /// <summary>The same; <paramref name="inPlace"/> derives the raw graph itself, for a caller that owns it and needs it no more.</summary>
    internal static CodeGraph Derive(RawGraph raw, DeriveOptions options, bool inPlace) => DeriveInPlace(raw, inPlace ? raw.Graph : raw.Graph.Clone(), options);

    private static CodeGraph DeriveInPlace(RawGraph raw, CodeGraph graph, DeriveOptions options)
    {
        var steps = options.Steps;
        if (steps.HasFlag(DeriveSteps.Metrics)) GraphMetrics.Compute(graph, node => raw.LanguageOf(node)?.Unused);
        if (steps.HasFlag(DeriveSteps.Layers)) Layering.Analyze(graph);
        if (steps.HasFlag(DeriveSteps.Di)) DependencyInjectionAnalysis.Compute(graph, node => raw.LanguageOf(node)?.Id);
        if (steps.HasFlag(DeriveSteps.Git) && raw.Options.Git)
        {
            if (options.GitFrom != null) GitEnrichment.Apply(graph, GitSnapshot.Capture(options.GitFrom));
            else if (raw.History != null) GitEnrichment.Apply(graph, raw.History, raw.Options);
            else if (raw.CarriedGit != null) GitEnrichment.Apply(graph, raw.CarriedGit);
        }

        if (steps.HasFlag(DeriveSteps.Stats)) graph.Stats = GraphStats.Compute(graph);
        return graph;
    }

    /// <summary>The language that takes a file, or every language found in a folder.</summary>
    private static List<ILanguageAnalyzer> Select(string path, LanguageRegistry registry, CancellationToken ct)
    {
        var full = Path.GetFullPath(path);
        if (File.Exists(full))
        {
            var language = registry.Languages.FirstOrDefault(l => l.CanAnalyzeFile(full));
            if (language != null) return new List<ILanguageAnalyzer> { language };
            if (Path.GetExtension(full).ToLowerInvariant() is ".sln" or ".slnx" or ".slnf")
                throw new ArgumentException($"'{Path.GetFileName(full)}' lists no project CodeMap can read (C# reads the .csproj projects of a solution). Analyze its folder instead.");
            throw new ArgumentException($"Unsupported input '{path}'. Use {string.Join(", ", registry.Languages.Select(l => l.Info.Inputs))} or a directory.");
        }

        if (Directory.Exists(full))
        {
            if (registry.BundleOwner(full) is { } owner) return new List<ILanguageAnalyzer> { owner }; // App.xcodeproj: a project, not a folder
            var found = registry.Languages.Where(l => l.Detect(full, ct)).ToList();
            if (found.Count > 0) return found;
            throw new ArgumentException($"No {string.Join(" or ", registry.Languages.Select(l => l.Info.Markers))} found in '{path}'.");
        }

        throw new FileNotFoundException($"Input '{path}' does not exist.");
    }
}
