using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using CodeMap.Model;

namespace CodeMap.Export;

public static class JsonExporter
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = false,
    };

    private static readonly JsonSerializerOptions Indented = new(Options) { WriteIndented = true };

    /// <summary>
    /// The same, for <see cref="ReadMap"/>: the object starts without a format, so a document that has no "format"
    /// of its own is told apart from a map (the model's default would fill it in).
    /// </summary>
    private static readonly JsonSerializerOptions Strict = new(Options)
    {
        TypeInfoResolver = new DefaultJsonTypeInfoResolver
        {
            Modifiers =
            {
                static info =>
                {
                    if (info.Type == typeof(CodeGraph)) info.CreateObject = static () => new CodeGraph { Format = "" };
                },
            },
        },
    };

    public static string Serialize(CodeGraph graph, bool indented = false) =>
        JsonSerializer.Serialize(graph, indented ? Indented : Options);

    public static void Write(CodeGraph graph, Stream stream, bool indented = false) =>
        JsonSerializer.Serialize(stream, graph, indented ? Indented : Options);

    public static CodeGraph Read(Stream stream) =>
        JsonSerializer.Deserialize<CodeGraph>(stream, Options) ?? throw new InvalidDataException("Empty CodeMap document.");

    public static CodeGraph Read(string path)
    {
        using var stream = File.OpenRead(path);
        return Read(stream);
    }

    /// <summary>
    /// Reads a saved map and makes sure it is one. <see cref="Read(string)"/> takes any JSON object, because every
    /// property of the model has a default: a package.json comes back as an empty map. This one wants
    /// <c>"format": "codemap"</c> (anywhere in the object) and a version this CodeMap reads.
    /// </summary>
    /// <exception cref="InvalidDataException">The file is not a map; the message says why.</exception>
    public static CodeGraph ReadMap(string path)
    {
        var name = Path.GetFileName(path);
        CodeGraph? graph;
        try
        {
            using var stream = File.OpenRead(path);
            graph = JsonSerializer.Deserialize<CodeGraph>(stream, Strict);
        }
        catch (JsonException ex)
        {
            throw new InvalidDataException($"'{name}' is not a CodeMap map: it does not read as one ({ex.Message})", ex);
        }

        if (graph == null || graph.Format.Length == 0) throw new InvalidDataException($"'{name}' is not a CodeMap map: it has no \"format\": \"codemap\".");
        if (graph.Format != CodeGraph.FormatName) throw new InvalidDataException($"'{name}' is not a CodeMap map: its \"format\" is \"{graph.Format}\", not \"codemap\".");
        if (!graph.Version.StartsWith("1.", StringComparison.Ordinal))
        {
            throw new InvalidDataException($"'{name}' is a CodeMap map of format version {graph.Version}; this CodeMap reads 1.x.");
        }

        return graph;
    }
}
