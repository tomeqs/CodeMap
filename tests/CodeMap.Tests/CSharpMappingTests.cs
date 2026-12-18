using CodeMap.Analysis;
using CodeMap.Loading;
using CodeMap.Model;

namespace CodeMap.Tests;

/// <summary>C# constructs that reach a member without naming it, and declarations that need care.</summary>
public class CSharpMappingTests
{
    private static CodeGraph Analyze(string code, string file = "App/Code.cs", params (string Path, string Content)[] more)
    {
        using var ws = new TestWorkspace().Project("App").File(file, code);
        foreach (var (path, content) in more) ws.File(path, content);
        return ws.Analyze();
    }

    [Fact]
    public void Indexers_are_accessed()
    {
        var graph = Analyze("""
            namespace App;
            internal class Grid
            {
                private readonly int[] _cells = new int[9];
                internal int this[int i] { get => _cells[i]; set => _cells[i] = value; }
                internal int this[string name] => name.Length;
                internal int this[int r, int c] => _cells[r * 3 + c];
            }
            public class GridUser
            {
                internal int Read(Grid g) => g[1];
                internal void Write(Grid g) { g[2] = 5; }
                internal int? ReadNull(Grid? g) => g?["x"];
                internal Grid Init() => new Grid { [0, 1] = 1 };
            }
            """);

        graph.AssertEdge("M:App.GridUser.Read(App.Grid)", EdgeKinds.Accesses, "P:App.Grid.Item(System.Int32)");
        graph.AssertEdge("M:App.GridUser.Write(App.Grid)", EdgeKinds.Accesses, "P:App.Grid.Item(System.Int32)");
        graph.AssertEdge("M:App.GridUser.ReadNull(App.Grid)", EdgeKinds.Accesses, "P:App.Grid.Item(System.String)");
        graph.AssertEdge("M:App.GridUser.Init", EdgeKinds.Accesses, "P:App.Grid.Item(System.Int32,System.Int32)");
        Assert.DoesNotContain(graph.Analysis.UnusedCandidates, id => id.StartsWith("P:App.Grid.Item", StringComparison.Ordinal));
    }

    [Fact]
    public void Members_called_by_the_language_are_used()
    {
        var graph = Analyze("""
            using System.Runtime.CompilerServices;
            namespace App;
            internal class Bag : System.Collections.IEnumerable
            {
                System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => _items.GetEnumerator();
                private readonly List<int> _items = new();
                internal void Add(int item) => _items.Add(item);
                public BagEnumerator GetEnumerator() => new(_items); // foreach takes only a public one
                internal void Deconstruct(out int first, out int count) { first = _items[0]; count = _items.Count; }
                internal int Length => _items.Count;
                internal int this[int i] => _items[i];
                internal Bag Slice(int start, int length) => this;
            }
            internal struct BagEnumerator
            {
                private readonly List<int> _items;
                private int _i;
                internal BagEnumerator(List<int> items) { _items = items; _i = -1; }
                public int Current => _items[_i];
                public bool MoveNext() => ++_i < _items.Count;
            }
            internal class Crate { internal List<int> Items = new(); }
            internal static class CrateExtensions
            {
                internal static List<int>.Enumerator GetEnumerator(this Crate c) => c.Items.GetEnumerator();
                internal static void Deconstruct(this Crate c, out int a, out int b) { a = 1; b = 2; }
            }
            internal class Job { internal JobAwaiter GetAwaiter() => new(); }
            internal struct JobAwaiter : INotifyCompletion
            {
                internal bool IsCompleted => true;
                internal int GetResult() => 1;
                public void OnCompleted(Action a) => a();
            }
            internal class Seq
            {
                internal Seq Where(Func<int, bool> f) => this;
                internal Seq Select(Func<int, int> f) => this;
            }
            public class User
            {
                public int Run()
                {
                    var bag = new Bag { 1, 2, 3 };
                    var sum = 0;
                    foreach (var x in bag) sum += x;
                    var (first, count) = bag;
                    return sum + first + count + bag[^1] + bag[1..2].Length;
                }
                public int Crates(Crate c)
                {
                    var t = 0;
                    foreach (var x in c) t += x;
                    (var a, var b) = c;
                    return t + a + b;
                }
                public async Task<int> Wait(Job job) => await job;
                public Seq Query(Seq s) => from x in s where x > 1 select x * 2;
                public bool Match(Bag b) => b is (1, var n) && n > 0;
            }
            """);

        var run = "M:App.User.Run";
        graph.AssertEdge(run, EdgeKinds.Calls, "M:App.Bag.Add(System.Int32)");
        graph.AssertEdge(run, EdgeKinds.Calls, "M:App.Bag.GetEnumerator");
        graph.AssertEdge(run, EdgeKinds.Calls, "M:App.BagEnumerator.MoveNext");
        graph.AssertEdge(run, EdgeKinds.Accesses, "P:App.BagEnumerator.Current");
        graph.AssertEdge(run, EdgeKinds.Calls, "M:App.Bag.Deconstruct(System.Int32@,System.Int32@)");
        graph.AssertEdge(run, EdgeKinds.Accesses, "P:App.Bag.Length");
        graph.AssertEdge(run, EdgeKinds.Accesses, "P:App.Bag.Item(System.Int32)");
        graph.AssertEdge(run, EdgeKinds.Calls, "M:App.Bag.Slice(System.Int32,System.Int32)");
        graph.AssertEdge("M:App.User.Crates(App.Crate)", EdgeKinds.Calls, "M:App.CrateExtensions.GetEnumerator(App.Crate)");
        graph.AssertEdge("M:App.User.Crates(App.Crate)", EdgeKinds.Calls, "M:App.CrateExtensions.Deconstruct(App.Crate,System.Int32@,System.Int32@)");
        graph.AssertEdge("M:App.User.Wait(App.Job)", EdgeKinds.Calls, "M:App.Job.GetAwaiter");
        graph.AssertEdge("M:App.User.Wait(App.Job)", EdgeKinds.Accesses, "P:App.JobAwaiter.IsCompleted");
        graph.AssertEdge("M:App.User.Wait(App.Job)", EdgeKinds.Calls, "M:App.JobAwaiter.GetResult");
        graph.AssertEdge("M:App.User.Query(App.Seq)", EdgeKinds.Calls, "M:App.Seq.Where(System.Func{System.Int32,System.Boolean})");
        graph.AssertEdge("M:App.User.Query(App.Seq)", EdgeKinds.Calls, "M:App.Seq.Select(System.Func{System.Int32,System.Int32})");
        graph.AssertEdge("M:App.User.Match(App.Bag)", EdgeKinds.Calls, "M:App.Bag.Deconstruct(System.Int32@,System.Int32@)");
        Assert.Empty(graph.Analysis.UnusedCandidates);
    }

    [Fact]
    public void Only_members_of_the_analyzed_code_get_implicit_edges()
    {
        using var ws = new TestWorkspace().Project("App").File("App/Code.cs", """
            namespace App;
            public record Point(int X, int Y);
            public class User
            {
                public async Task<int> Run(List<int> items, Point p)
                {
                    var (x, y) = p;
                    foreach (var item in items) x += item;
                    await Task.Delay(1);
                    var dictionary = new Dictionary<string, int> { ["a"] = 1 };
                    return x + y + dictionary["a"] + (p == new Point(1, 2) ? 1 : 0);
                }
            }
            """);
        var graph = ws.Analyze(options: new AnalyzerOptions { Git = false, IncludeExternal = true });

        // Record Deconstruct and ==, List enumeration, Task awaiting, Dictionary Add: none of them is a node or an external type edge.
        // Only Task.Delay, which is written out, is a call.
        var run = graph.Edges.Where(e => e.Source == "M:App.User.Run(System.Collections.Generic.List{System.Int32},App.Point)").ToList();
        Assert.Equal(new[] { "T:System.Threading.Tasks.Task" }, run.Where(e => e.Kind == EdgeKinds.Calls).Select(e => e.Target));
        Assert.DoesNotContain(run, e => e.Target == "T:App.Point" && e.Kind != EdgeKinds.Accepts && e.Kind != EdgeKinds.Instantiates);
    }

    [Fact]
    public void User_defined_operators_and_conversions_are_calls()
    {
        var graph = Analyze("""
            namespace App;
            public readonly struct Money
            {
                public decimal Amount { get; }
                public Money(decimal amount) => Amount = amount;
                public static Money operator +(Money a, Money b) => new(a.Amount + b.Amount);
                public static bool operator ==(Money a, Money b) => a.Amount == b.Amount;
                public static bool operator !=(Money a, Money b) => !(a == b);
                public static implicit operator Money(decimal d) => new(d);
                public static explicit operator decimal(Money m) => m.Amount;
                public static Money operator -(Money a) => new(-a.Amount);
                public static Money operator ++(Money a) => new(a.Amount + 1);
                public override bool Equals(object? o) => o is Money m && m == this;
                public override int GetHashCode() => Amount.GetHashCode();
            }
            internal class OperatorUser
            {
                internal Money Sum(Money a, Money b) => a + b;
                internal bool Same(Money a, Money b) => a == b;
                internal Money Convert(decimal d) { Money m = d; return m; }
                internal Money Returned(decimal d) => d;
                internal void Argument() => Take(5m);
                internal decimal Back(Money m) => (decimal)m;
                internal Money Negate(Money m) => -m;
                internal Money Inc(Money m) { m++; return m; }
                internal Money Compound(Money a, Money b) { a += b; return a; }
                internal void Take(Money m) { }
            }
            """);

        graph.AssertEdge("M:App.OperatorUser.Sum(App.Money,App.Money)", EdgeKinds.Calls, "M:App.Money.op_Addition(App.Money,App.Money)");
        graph.AssertEdge("M:App.OperatorUser.Same(App.Money,App.Money)", EdgeKinds.Calls, "M:App.Money.op_Equality(App.Money,App.Money)");
        graph.AssertEdge("M:App.Money.op_Inequality(App.Money,App.Money)", EdgeKinds.Calls, "M:App.Money.op_Equality(App.Money,App.Money)");
        graph.AssertEdge("M:App.OperatorUser.Convert(System.Decimal)", EdgeKinds.Calls, "M:App.Money.op_Implicit(System.Decimal)~App.Money");
        graph.AssertEdge("M:App.OperatorUser.Returned(System.Decimal)", EdgeKinds.Calls, "M:App.Money.op_Implicit(System.Decimal)~App.Money");
        graph.AssertEdge("M:App.OperatorUser.Argument", EdgeKinds.Calls, "M:App.Money.op_Implicit(System.Decimal)~App.Money");
        graph.AssertEdge("M:App.OperatorUser.Back(App.Money)", EdgeKinds.Calls, "M:App.Money.op_Explicit(App.Money)~System.Decimal");
        graph.AssertEdge("M:App.OperatorUser.Negate(App.Money)", EdgeKinds.Calls, "M:App.Money.op_UnaryNegation(App.Money)");
        graph.AssertEdge("M:App.OperatorUser.Inc(App.Money)", EdgeKinds.Calls, "M:App.Money.op_Increment(App.Money)");
        graph.AssertEdge("M:App.OperatorUser.Compound(App.Money,App.Money)", EdgeKinds.Calls, "M:App.Money.op_Addition(App.Money,App.Money)");
    }

    [Fact]
    public void Constructor_chains_and_creations_call_the_constructor()
    {
        var graph = Analyze("""
            namespace App;
            public class Animal
            {
                protected Animal(string name) { Name = name; }
                public string Name { get; }
            }
            public class Dog : Animal
            {
                public Dog() : this("Rex") { }
                public Dog(string name) : base(name) { }
            }
            public class Cat(string name) : Animal(name);
            public class Collar { public int Size { get; set; } }
            internal class Kennel
            {
                internal Animal Make() => new Dog("Fido");
                internal Animal Make2() { Dog d = new(); return d; }
                internal Animal Make3() => new Cat("Tom");
                internal Collar Make4() => new() { Size = 2 };
                internal void Fail() => throw new ArgumentException("no");
            }
            """);

        graph.AssertEdge("M:App.Dog.#ctor", EdgeKinds.Calls, "M:App.Dog.#ctor(System.String)");
        graph.AssertEdge("M:App.Dog.#ctor(System.String)", EdgeKinds.Calls, "M:App.Animal.#ctor(System.String)");
        graph.AssertEdge("T:App.Cat", EdgeKinds.Calls, "M:App.Animal.#ctor(System.String)");
        graph.AssertEdge("M:App.Kennel.Make", EdgeKinds.Calls, "M:App.Dog.#ctor(System.String)");
        graph.AssertEdge("M:App.Kennel.Make", EdgeKinds.Instantiates, "T:App.Dog");
        graph.AssertEdge("M:App.Kennel.Make2", EdgeKinds.Calls, "M:App.Dog.#ctor");
        // A primary or implicit constructor has no node: the creation is enough.
        graph.AssertNoEdge("M:App.Kennel.Make3", EdgeKinds.Calls, "T:App.Cat");
        graph.AssertNoEdge("M:App.Kennel.Make4", EdgeKinds.Calls, "T:App.Collar");
        Assert.Equal(new[] { EdgeKinds.Instantiates }, graph.Edges.Where(e => e.Source == "M:App.Kennel.Make").Select(e => e.Kind).Except(new[] { EdgeKinds.Calls, EdgeKinds.Returns }));
    }

    [Fact]
    public void Assembly_attributes_are_read()
    {
        var graph = Analyze("""
            [assembly: App.Startup(typeof(App.Boot))]
            namespace App;
            [AttributeUsage(AttributeTargets.Assembly)]
            internal sealed class StartupAttribute(Type type) : Attribute { public Type Type { get; } = type; }
            internal class Boot { }
            """);

        graph.AssertEdge("project:App", EdgeKinds.DecoratedWith, "T:App.StartupAttribute");
        graph.AssertEdge("project:App", EdgeKinds.Uses, "T:App.Boot");
        Assert.DoesNotContain("T:App.Boot", graph.Analysis.UnusedCandidates);
    }

    [Fact]
    public void Aliases_reach_their_type_arguments()
    {
        var graph = Analyze("""
            using FooList = System.Collections.Generic.List<App.Foo>;
            using Pair = (App.Left, App.Right);
            namespace App;
            internal class Foo { }
            internal class Left { }
            internal class Right { }
            public class User
            {
                private FooList _list = new FooList();
                internal Pair Get() => default;
                internal int Count() => _list.Count;
            }
            """);

        graph.AssertEdge("F:App.User._list", EdgeKinds.Holds, "T:App.Foo");
        graph.AssertEdge("M:App.User.Get", EdgeKinds.Returns, "T:App.Left");
        graph.AssertEdge("M:App.User.Get", EdgeKinds.Returns, "T:App.Right");
        Assert.DoesNotContain(graph.Analysis.UnusedCandidates, id => id.StartsWith("T:", StringComparison.Ordinal));
    }

    [Fact]
    public void An_inherited_method_implements_the_interface_member()
    {
        var graph = Analyze("""
            namespace App;
            internal interface IRun { void Run(); }
            internal class Base { public void Run() { } }
            internal class Derived : Base, IRun { }
            internal class Other : Base, IRun { }
            """);

        var edge = Assert.Single(graph.Edges, e => e.Source == "M:App.Base.Run" && e.Kind == EdgeKinds.Implements);
        Assert.Equal("M:App.IRun.Run", edge.Target);
        Assert.Equal(1, edge.Weight);
    }

    [Fact]
    public void A_field_like_override_event_overrides()
    {
        var graph = Analyze("""
            namespace App;
            internal abstract class Source { public abstract event EventHandler? Changed; }
            internal class Impl : Source { public override event EventHandler? Changed; }
            """);

        graph.AssertEdge("E:App.Impl.Changed", EdgeKinds.Overrides, "E:App.Source.Changed");
    }

    [Fact]
    public void Only_a_comment_at_the_top_marks_a_file_as_generated()
    {
        var graph = Analyze("""
            namespace App;
            internal static class Help
            {
                // Mentions <auto-generated> code, but is hand-written.
                internal const string Text = "--generated  include generated code (<auto-generated>)";
            }
            """, "App/Help.cs", ("App/Gen.cs", """
            // <auto-generated/>
            namespace App;
            internal class Generated { }
            """), ("App/Later.cs", """
            using System;
            // <auto-generated/>
            namespace App;
            internal class Later { }
            """));

        graph.Node("T:App.Help");
        graph.Node("T:App.Later");
        Assert.DoesNotContain(graph.Nodes, n => n.Id == "T:App.Generated");
    }

    [Fact]
    public void File_local_types_of_different_files_stay_apart()
    {
        var graph = Analyze("""
            namespace App;
            file class Helper { public static int FromA() => 1; }
            internal class UserA { public int Go() => Helper.FromA(); }
            """, "App/FileA.cs", ("App/FileB.cs", """
            namespace App;
            file class Helper
            {
                public static int FromB() => 2;
                public class Inner { public void Deep() { } }
            }
            internal class UserB { public int Go() { new Helper.Inner().Deep(); return Helper.FromB(); } }
            """));

        graph.AssertEdge("M:App.UserA.Go", EdgeKinds.Calls, "M:App.Helper~FileA.FromA");
        graph.AssertEdge("M:App.UserB.Go", EdgeKinds.Calls, "M:App.Helper~FileB.FromB");
        graph.AssertEdge("M:App.UserB.Go", EdgeKinds.Calls, "M:App.Helper~FileB.Inner.Deep");
        Assert.Equal("T:App.Helper~FileA", graph.Node("M:App.Helper~FileA.FromA").Parent);
        Assert.Equal("T:App.Helper~FileB", graph.Node("T:App.Helper~FileB.Inner").Parent);
        Assert.Equal("App/FileB.cs", graph.Node("T:App.Helper~FileB").Location!.File);
        Assert.Null(graph.Node("T:App.Helper~FileB").ExtraLocations);
    }

    [Fact]
    public void Generated_halves_of_a_partial_type_count_for_the_type()
    {
        using var ws = new TestWorkspace()
            .Project("App")
            .File("App/Controls.cs", """
                namespace App;
                public class Button { public event EventHandler? Click; }
                public class Form { }
                """)
            .File("App/Form1.cs", """
                namespace App;
                public partial class Form1 : Form
                {
                    public Form1() { InitializeComponent(); }
                    private void button1_Click(object? sender, EventArgs e) { }
                }
                """)
            .File("App/Form1.Designer.cs", """
                namespace App;
                partial class Form1
                {
                    private Button button1 = null!;
                    private void InitializeComponent()
                    {
                        button1 = new Button();
                        button1.Click += new EventHandler(button1_Click);
                    }
                }
                """)
            .File("App/Resources.Designer.cs", """
                namespace App;
                internal class Resources { internal static string Title => "x"; }
                """);
        var graph = ws.Analyze();

        graph.AssertEdge("T:App.Form1", EdgeKinds.Calls, "M:App.Form1.button1_Click(System.Object,System.EventArgs)");
        graph.AssertEdge("T:App.Form1", EdgeKinds.Instantiates, "T:App.Button");
        graph.AssertEdge("T:App.Form1", EdgeKinds.Subscribes, "E:App.Button.Click");
        Assert.DoesNotContain("M:App.Form1.button1_Click(System.Object,System.EventArgs)", graph.Analysis.UnusedCandidates);
        Assert.Equal("App/Form1.cs", graph.Node("T:App.Form1").Location!.File);
        Assert.Null(graph.Node("T:App.Form1").ExtraLocations);
        Assert.DoesNotContain(graph.Nodes, n => n.Id is "F:App.Form1.button1" or "M:App.Form1.InitializeComponent" or "T:App.Resources");
        Assert.DoesNotContain(graph.Edges, e => e.Source == e.Target);
        // A line of Form1.Designer.cs would be read as one of Form1.cs.
        Assert.All(graph.Edges.Where(e => e.Source == "T:App.Form1"), e => Assert.Equal(0, e.Line));
    }

    [Fact]
    public void A_multi_targeted_project_is_read_for_its_newest_dotnet()
    {
        using var ws = new TestWorkspace()
            .File("App/App.csproj", """
                <Project Sdk="Microsoft.NET.Sdk">
                  <PropertyGroup><TargetFrameworks>netstandard2.0;net48;net6.0;net8.0;netcoreapp3.1</TargetFrameworks></PropertyGroup>
                </Project>
                """)
            .File("App/Code.cs", """
                namespace App;
                public class C
                {
                #if NET8_0_OR_GREATER
                    public void Modern() { }
                #else
                    public void Old() { }
                #endif
                }
                """);
        var graph = ws.Analyze();

        graph.Node("M:App.C.Modern");
        Assert.DoesNotContain(graph.Nodes, n => n.Id == "M:App.C.Old");
        Assert.Contains("net8.0", graph.Node("project:App").Signature);
    }

    [Fact]
    public void A_package_newer_than_the_framework_copy_wins()
    {
        using var ws = new TestWorkspace()
            .Project("App")
            .File("App/Code.cs", """
                namespace App;
                public class User { public System.Collections.Immutable.NewerMarker Make() => new(); }
                """);
        // A package with System.Collections.Immutable 99.0, which the framework also has, in an older version.
        var package = Path.Combine(ws.Root, "packages", "fake.immutable", "99.0.0", "lib", "net8.0");
        Directory.CreateDirectory(package);
        var library = Microsoft.CodeAnalysis.CSharp.CSharpCompilation.Create(
            "System.Collections.Immutable",
            new[] { Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree.ParseText("""
                [assembly: System.Reflection.AssemblyVersion("99.0.0.0")]
                namespace System.Collections.Immutable { public class NewerMarker { } }
                """) },
            new[] { Microsoft.CodeAnalysis.MetadataReference.CreateFromFile(typeof(object).Assembly.Location) },
            new Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions(Microsoft.CodeAnalysis.OutputKind.DynamicallyLinkedLibrary));
        using (var dll = File.Create(Path.Combine(package, "System.Collections.Immutable.dll"))) Assert.True(library.Emit(dll).Success);
        ws.File("App/obj/project.assets.json", $$"""
            {
              "version": 3,
              "targets": { "net8.0": { "Fake.Immutable/99.0.0": { "type": "package", "compile": { "lib/net8.0/System.Collections.Immutable.dll": {} } } } },
              "libraries": { "Fake.Immutable/99.0.0": { "type": "package", "path": "fake.immutable/99.0.0" } },
              "packageFolders": { "{{Path.Combine(ws.Root, "packages").Replace("\\", "/")}}/": {} }
            }
            """);

        var graph = ws.Analyze(options: new AnalyzerOptions { Git = false, IncludeExternal = true });

        graph.AssertEdge("M:App.User.Make", EdgeKinds.Returns, "T:System.Collections.Immutable.NewerMarker");
    }

    [Theory]
    [InlineData("net8.0;netstandard2.0", "net8.0")]
    [InlineData("netstandard2.0;net8.0", "net8.0")]
    [InlineData("net48;netstandard2.1", "netstandard2.1")]
    [InlineData("net462;net48", "net48")]
    [InlineData("net8.0;net10.0;net9.0", "net10.0")]
    [InlineData("net8.0-windows;net8.0", "net8.0-windows")]
    [InlineData("netcoreapp3.1;netstandard2.1", "netcoreapp3.1")]
    [InlineData(" net6.0 ; ", "net6.0")]
    [InlineData("", null)]
    public void The_newest_target_framework_is_chosen(string frameworks, string? expected) =>
        Assert.Equal(expected, MsBuildEvaluation.NewestTargetFramework(frameworks));

    [Fact]
    public void Signatures_and_counts_are_right()
    {
        var graph = Analyze("""
            namespace App;
            public enum Status { Open, Paid }
            public sealed partial class Order
            {
                public Status State() => Status.Paid;
            }
            public partial class Order { }
            """, "App/Code.cs", ("App/Program.cs", """
            await Task.Delay(1);
            return 0;
            """));

        Assert.Equal("public sealed partial class Order", graph.Node("T:App.Order").Signature);
        Assert.Equal(1, graph.Edges.Single(e => e.Source == "M:App.Order.State" && e.Kind == EdgeKinds.Uses && e.Target == "T:App.Status").Weight);
        var main = graph.Nodes.Single(n => n.Name == "Main (top-level statements)");
        Assert.Equal("static async Task<int> Main(string[] args)", main.Signature);
    }
}
