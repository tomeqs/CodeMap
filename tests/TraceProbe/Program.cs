// Throws from each kind of code the compiler renames (async methods, iterators, lambdas, local functions, generics,
// nested types, constructors, accessors, operators, explicit interface members, records, top-level statements) and
// prints the exceptions: the .NET 8 stack traces of tests/CodeMap.Tests/Golden/traces/trace-probe.dotnet8.txt.
//   dotnet run --project tests/TraceProbe
using Probe.Orders;

var scenarios = new (string Name, Func<Task> Run)[]
{
    ("async", () => new OrderService().PlaceAsync(3)),
    ("iterator", () => { _ = new OrderService().Lines().ToList(); return Task.CompletedTask; }),
    ("lambda", () => { _ = new OrderService().Totals(); return Task.CompletedTask; }),
    ("closure", () => { new OrderService().Capture(5); return Task.CompletedTask; }),
    ("local", () => { new OrderService().WithLocal(); return Task.CompletedTask; }),
    ("generic", () => { new Repository<Order>().Get<int>(7); return Task.CompletedTask; }),
    ("nested", () => { new Outer.Inner().Fail(); return Task.CompletedTask; }),
    ("ctor", () => { _ = new Order(-1); return Task.CompletedTask; }),
    ("cctor", () => { _ = Settings.Value; return Task.CompletedTask; }),
    ("property", () => { _ = new Order(1).Total; return Task.CompletedTask; }),
    ("operator", () => { _ = new Money(1) + new Money(-5); return Task.CompletedTask; }),
    ("explicit", () => { ((IValidator)new OrderService()).Validate(); return Task.CompletedTask; }),
    ("record", () => { _ = new Point(1, 2).Distance(); return Task.CompletedTask; }),
    ("inner", () => { new OrderService().Wrap(); return Task.CompletedTask; }),
    ("aggregate", () => new OrderService().Both()),
    ("toplevel", () => { Local(); return Task.CompletedTask; }),
    ("toplevel-lambda", () => { Action a = () => throw new InvalidOperationException("from a top-level lambda"); a(); return Task.CompletedTask; }),
    ("wait", () => { Extra.Wait(); return Task.CompletedTask; }),
    ("multiline", () => { Extra.Multiline(); return Task.CompletedTask; }),
    ("async-lambda", () => Extra.AsyncLambda()),
    ("overload", () => { new OrderService().Add(1, "x"); return Task.CompletedTask; }),
    ("wait-all", () => { Extra.WaitAll(); return Task.CompletedTask; }),
};

foreach (var (name, run) in scenarios)
{
    Console.WriteLine($"===== {name}");
    try { await run(); }
    catch (Exception ex) { Console.WriteLine(ex.ToString()); }
}

static void Local() => throw new NotSupportedException("top-level local function");
