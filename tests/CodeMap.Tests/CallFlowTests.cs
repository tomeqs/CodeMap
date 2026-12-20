using System.Text;
using CodeMap.Export;
using CodeMap.Insights;

namespace CodeMap.Tests;

/// <summary>
/// The C# call flow (CodeMap.Insights.CallFlow) gives what the viewer's Flow view shows: the entry points, the flows
/// and their sequence diagrams of the golden maps, as viewer/src/data/flow.js computes them
/// (Golden/*.flows.txt, made by Golden/flows.mjs; regenerate them after a change to flow.js).
/// </summary>
public class CallFlowTests
{
    [Theory]
    [InlineData("shop")]
    [InlineData("booking")]
    [InlineData("shop-py")]
    [InlineData("shop-cpp")]
    [InlineData("shop-swift")]
    public void Flows_match_what_the_viewer_computes(string name)
    {
        var golden = Path.Combine(GoldenTests.RepoRoot(), "tests", "CodeMap.Tests", "Golden");
        var json = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(Path.Combine(golden, name + ".codemap.json")))!;
        json["generatedAt"] = "2026-01-01T00:00:00Z"; // the golden files hold "(time)"
        var graph = System.Text.Json.JsonSerializer.Deserialize<CodeMap.Model.CodeGraph>(json.ToJsonString(), JsonExporter.Options)!;
        var flows = new CallFlow(new GraphIndex(graph));

        var sb = new StringBuilder();
        foreach (var entry in flows.FindEntryPoints())
        {
            sb.Append($"## {entry.Node.Id} ({entry.Role}, reach {entry.Reach}): {string.Join(", ", entry.Methods.Select(m => m.Id))}\n");
            var flow = flows.Build(new[] { entry.Node.Id });
            sb.Append($"methods {flow.Methods.Count}, types {flow.Types}, depth {flow.Depth}, truncated {(flow.Truncated ? "true" : "false")}\n");
            foreach (var root in flow.Tree) sb.Append(flows.ToMermaid(root)).Append('\n');
        }

        var expected = File.ReadAllText(Path.Combine(golden, name + ".flows.txt")).ReplaceLineEndings("\n");
        Assert.Equal(expected, sb.ToString());
    }

    [Fact]
    public void A_creation_shows_what_its_constructor_calls()
    {
        using var ws = new TestWorkspace().Project("App").File("App/Code.cs", """
            namespace App;
            public static class Log { public static void Write(string text) { } }
            public class Animal { protected Animal(string name) { Log.Write(name); } }
            public class Dog : Animal
            {
                public Dog() : this("Rex") { }
                public Dog(string name) : base(name) { }
                public void Bark() { }
            }
            public class Plain { public Plain() { } }
            public class Kennel
            {
                public void Fill()
                {
                    var dog = new Dog();
                    var plain = new Plain();
                    dog.Bark();
                    Again();
                }

                private void Again() { var other = new Dog(); }
            }
            """);
        var graph = ws.Analyze();
        var flows = new CallFlow(new GraphIndex(graph));

        var flow = flows.Build(new[] { "M:App.Kennel.Fill" });

        var root = Assert.Single(flow.Tree);
        var dog = root.Children.First(c => c.Kind == "create" && c.Id == "T:App.Dog");
        Assert.Equal(new[] { "M:App.Dog.#ctor" }, dog.Children.Select(c => c.Id));
        Assert.Equal(new[] { "M:App.Dog.#ctor(System.String)" }, dog.Children[0].Children.Select(c => c.Id));
        // Constructors are methods of the flow; the creations are not calls next to them.
        Assert.Equal(
            new[] { "M:App.Kennel.Fill", "M:App.Dog.#ctor", "M:App.Dog.#ctor(System.String)", "M:App.Animal.#ctor(System.String)", "M:App.Log.Write(System.String)", "M:App.Plain.#ctor", "M:App.Dog.Bark", "M:App.Kennel.Again" },
            flow.Methods.Select(m => m.Id));
        Assert.DoesNotContain(root.Children, c => c.Kind == "call" && c.Node.Kind == "constructor");
        Assert.Equal("""
            sequenceDiagram
                autonumber
                participant P0 as Kennel
                participant P1 as Dog
                participant P2 as Animal
                participant P3 as Log
                Note over P0: Fill()
                P0-)P1: new Dog
                activate P1
                P1->>P1: Dog()
                activate P1
                P1->>P2: Animal()
                activate P2
                P2->>P3: Write()
                deactivate P2
                deactivate P1
                deactivate P1
                P0->>P1: Bark()
                P0->>P0: Again()
                activate P0
                P0-)P1: new Dog (see above)
                deactivate P0

            """.ReplaceLineEndings("\n"), flows.ToMermaid(root));
    }
}
