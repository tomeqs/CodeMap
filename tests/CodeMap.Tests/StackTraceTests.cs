using System.Text;
using System.Text.RegularExpressions;
using CodeMap.Export;
using CodeMap.Insights;

namespace CodeMap.Tests;

/// <summary>
/// The C# reading of stack traces (CodeMap.Insights.StackTraceMap, codemap mcp's stack_trace) gives what the viewer's Trace
/// view shows: the traces of Golden/traces/&lt;map&gt;.*.txt on the golden maps, as viewer/src/data/stacktrace.js reads
/// them (Golden/*.traces.txt, made by Golden/traces.mjs; regenerate them after a change to stacktrace.js).
/// </summary>
public class StackTraceTests
{
    [Theory]
    [InlineData("shop")]
    [InlineData("booking")]
    [InlineData("trace-probe")]
    public void Traces_match_what_the_viewer_reads(string name)
    {
        var golden = Path.Combine(GoldenTests.RepoRoot(), "tests", "CodeMap.Tests", "Golden");
        var index = new GraphIndex(LoadGolden(golden, name));
        var traces = new StackTraceMap(index);
        var flows = new CallFlow(index);

        var parts = new List<string>();
        var files = Directory.GetFiles(Path.Combine(golden, "traces"), name + ".*.txt").Select(Path.GetFileName).Order(StringComparer.Ordinal);
        foreach (var file in files)
        {
            foreach (var (title, text) in Pastes(File.ReadAllText(Path.Combine(golden, "traces", file!)).ReplaceLineEndings("\n")))
            {
                parts.Add($"## {file}{(title.Length > 0 ? " " + title : "")}");
                var trace = traces.Build(text);
                parts.Add(StackTraceMap.TraceText(trace));
                parts.AddRange(trace.Roots.Select(r => flows.ToMermaid(r.Step)));
            }
        }

        var expected = File.ReadAllText(Path.Combine(golden, name + ".traces.txt")).ReplaceLineEndings("\n");
        Assert.Equal(expected, string.Join("\n", parts));
    }

    [Fact]
    public void Every_frame_of_the_probe_app_is_found_on_its_map()
    {
        var golden = Path.Combine(GoldenTests.RepoRoot(), "tests", "CodeMap.Tests", "Golden");
        var traces = new StackTraceMap(new GraphIndex(LoadGolden(golden, "trace-probe")));
        var text = File.ReadAllText(Path.Combine(golden, "traces", "trace-probe.dotnet8.txt"));

        var trace = traces.Build(text);

        // The probe's own frames are all in its code; the rest are .NET's.
        var frames = trace.Exceptions.SelectMany(e => e.Frames).ToList();
        Assert.NotEmpty(frames);
        var own = frames.Where(f => f.Method.StartsWith("Probe.", StringComparison.Ordinal) || f.Method.StartsWith("Program.", StringComparison.Ordinal)).ToList();
        Assert.True(own.Count > 40, $"{own.Count} frames of the probe");
        Assert.All(own, f => Assert.Equal("code", f.Status));
        Assert.All(own, f => Assert.False(f.LineOutside, f.Text));
        Assert.All(frames.Where(f => f.Method.StartsWith("System.", StringComparison.Ordinal)), f => Assert.Equal("outside", f.Status));
    }

    [Fact]
    public void Reads_the_parts_of_a_trace()
    {
        const string text = """
            fail: Microsoft.AspNetCore.Server.Kestrel[13]
                  Connection id "0HN", Request id "0HN:1": An unhandled exception was thrown by the application.
                  System.InvalidOperationException: Could not place the order
                  for cart 42
                   ---> Shop.DomainException: Currencies differ
                     at Shop.Money.op_Addition(Money a, Money b) in /build/src/Shop/Money.cs:line 12
                     at Shop.Orders.<>c.<Total>b__3_0(Line l) in /build/src/Shop/Orders/Order.cs:line 20
                     --- End of inner exception stack trace ---
                     at Shop.Orders.OrderService.<PlaceAsync>d__4.MoveNext() in /build/src/Shop/Orders/OrderService.cs:line 30
                  --- End of stack trace from previous location ---
                     at Microsoft.AspNetCore.Routing.EndpointMiddleware.Invoke(HttpContext context)
            """;

        var exceptions = StackTraceMap.Parse(text);

        Assert.Equal(2, exceptions.Count);
        Assert.Equal("System.InvalidOperationException", exceptions[0].Type);
        Assert.Equal("Could not place the order\nfor cart 42", exceptions[0].Message);
        Assert.Equal(0, exceptions[1].Parent);
        Assert.Equal(1, exceptions[1].Depth);
        Assert.Equal(new[] { "Shop.Money.op_Addition", "Shop.Orders.<>c.<Total>b__3_0" }, exceptions[1].Frames.Select(f => f.Method));
        Assert.Equal(12, exceptions[1].Frames[0].Line);
        var outer = exceptions[0].Frames;
        Assert.Equal(new[] { false, true }, outer.Select(f => f.Boundary));
        Assert.Null(outer[1].File);

        Assert.Equal("lambda in Total", StackTraceMap.DecodeMethod("Shop.Orders.<>c.<Total>b__3_0").Note);
        Assert.Equal("async or iterator in PlaceAsync", StackTraceMap.DecodeMethod("Shop.Orders.OrderService.<PlaceAsync>d__4.MoveNext").Note);
        Assert.Equal("local function Check in Place", StackTraceMap.DecodeMethod("Shop.Orders.OrderService.<Place>g__Check|3_0").Note);
        Assert.Equal(new[] { "Shop", "Settings", ".cctor" }, StackTraceMap.DecodeMethod("Shop.Settings..cctor").Segments);
    }

    internal static CodeMap.Model.CodeGraph LoadGolden(string golden, string name)
    {
        var json = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(Path.Combine(golden, name + ".codemap.json")))!;
        json["generatedAt"] = "2026-01-01T00:00:00Z"; // the golden files hold "(time)"
        return System.Text.Json.JsonSerializer.Deserialize<CodeMap.Model.CodeGraph>(json.ToJsonString(), JsonExporter.Options)!;
    }

    /// <summary>A file holds one paste, or several after <c>===== name</c> lines (as Golden/traces.mjs splits them).</summary>
    private static IEnumerable<(string Title, string Text)> Pastes(string text)
    {
        var parts = Regex.Split(text, @"^===== (.*)\n", RegexOptions.Multiline);
        if (parts[0].Trim().Length > 0) yield return ("", parts[0]);
        for (var i = 1; i < parts.Length; i += 2) yield return (parts[i].Trim(), i + 1 < parts.Length ? parts[i + 1] : "");
    }
}
