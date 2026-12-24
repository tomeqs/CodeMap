using System.Text;
using System.Text.RegularExpressions;
using CodeMap.Model;

namespace CodeMap.Insights;

/// <summary>
/// .NET stack traces on the map. Reads the text of an exception (Exception.ToString(), a log, a crash report), finds the
/// member of the analyzed code each frame ran in, and lays the frames out as a call chain: from the entry (the last
/// frame) down to where the exception was thrown. Inner exceptions continue the chain of the exception that wraps them.
/// The same rules as the viewer's Trace view (viewer/src/data/stacktrace.js): both are checked against
/// tests/CodeMap.Tests/Golden/*.traces.txt (made by Golden/traces.mjs).
/// </summary>
public sealed class StackTraceMap
{
    /// <summary>One <c>at …</c> line, and the node of the map it ran in.</summary>
    public sealed class Frame
    {
        /// <summary>From the top (where it was thrown) down, from 0.</summary>
        public int Index { get; init; }

        /// <summary>The exception the frame belongs to (<see cref="TraceException.Index"/>).</summary>
        public int Exception { get; init; }

        public required string Text { get; init; }
        public required string Method { get; init; }
        public required string Params { get; init; }

        /// <summary><c>+MoveNext()</c> after the method (.NET Framework's async frames).</summary>
        public bool StateMachine { get; init; }

        /// <summary>As the trace has it (absolute, from the machine that ran it); null when it has none.</summary>
        public string? File { get; init; }

        public int Line { get; init; }

        /// <summary>An async boundary (<c>--- End of stack trace from previous location ---</c>) right above it.</summary>
        public bool Boundary { get; init; }

        /// <summary>code (in the map's code), file (matched by file and line only), outside (.NET, packages), missing (has a file the map does not).</summary>
        public string Status { get; internal set; } = "outside";

        public GraphNode? Node { get; internal set; }

        /// <summary>What the compiler made of the member: "lambda in Place", "async or iterator in PlaceAsync", "static constructor".</summary>
        public string? Note { get; internal set; }

        /// <summary>The matched member's lines no longer hold the frame's line: the code changed since the build.</summary>
        public bool LineOutside { get; internal set; }

        /// <summary>What a run of frames outside the code is called: the first two parts of the namespace (<c>Microsoft.AspNetCore</c>).</summary>
        public string Group { get; internal set; } = "";
    }

    public sealed class TraceException
    {
        public int Index { get; init; }

        /// <summary>Null: frames without a header.</summary>
        public string? Type { get; init; }

        public string Message { get; internal set; } = "";

        /// <summary>The exception that wraps it (an inner exception), else null.</summary>
        public int? Parent { get; init; }

        public int Depth { get; init; }
        public List<Frame> Frames { get; } = new();

        /// <summary>The short name of the type: <c>InvalidOperationException</c>.</summary>
        public string Name => Type != null ? Type.Split('.', '+')[^1] : "Stack trace";
    }

    /// <summary>A chain of the trace: one per exception that is not inside another.</summary>
    public sealed record Root(CallFlow.Step Step, string Title, TraceException Exception);

    public sealed record TraceStats(int Exceptions, int Frames, int InCode, int Methods, int Types, int Depth);

    /// <summary>A trace laid out on the map.</summary>
    public sealed class Trace
    {
        internal Trace(List<TraceException> exceptions, List<Root> roots, Dictionary<CallFlow.Step, StepInfo> steps)
        {
            Exceptions = exceptions;
            Roots = roots;
            _steps = steps;
        }

        private readonly Dictionary<CallFlow.Step, StepInfo> _steps;

        public List<TraceException> Exceptions { get; }

        /// <summary>The chains as call flow trees (kind call; Recursive and Throws set), for <see cref="CallFlow.ToMermaid"/>.</summary>
        public List<Root> Roots { get; }

        /// <summary>The trace's methods, each once, in the order of the chains.</summary>
        public List<GraphNode> Methods { get; } = new();

        /// <summary>The shortest depth of each method in the chains (the entry is 0).</summary>
        public Dictionary<string, int> DepthOf { get; } = new(StringComparer.Ordinal);

        /// <summary>Where the exceptions were thrown, as far as the code goes.</summary>
        public List<string> ThrowSites { get; } = new();

        /// <summary>Where an exception that wraps another was thrown (it caught the inner one).</summary>
        public List<string> WrapSites { get; } = new();

        public TraceStats Stats { get; internal set; } = new(0, 0, 0, 0, 0, 0);

        /// <summary>The frames a step of the chains stands for (a method's lambdas and iterators are the method too).</summary>
        public IReadOnlyList<Frame> FramesOf(CallFlow.Step step) => _steps.TryGetValue(step, out var info) ? info.Frames : Array.Empty<Frame>();

        /// <summary>How many frames outside the code ran between the step's caller and the step.</summary>
        public int ViaOf(CallFlow.Step step) => _steps.TryGetValue(step, out var info) ? info.Via : 0;

        /// <summary>The frames that ran in a node of the map.</summary>
        public IEnumerable<Frame> FramesOf(string id) => Exceptions.SelectMany(e => e.Frames).Where(f => f.Node?.Id == id);

        /// <summary>What went wrong, in a line: the exceptions of the first trace from the outer one in (<c>ApplicationException → DivideByZeroException</c>).</summary>
        public string Summary
        {
            get
            {
                var roots = Exceptions.Where(e => e.Parent == null).ToList();
                if (roots.Count == 0) return "No stack trace";
                var chain = new List<string>();
                for (var e = roots[0]; e != null && chain.Count < 4; e = Exceptions.FirstOrDefault(x => x.Parent == e.Index)) chain.Add(e.Name);
                var more = roots.Count - 1;
                return string.Join(" → ", chain) + (more > 0 ? $" + {more} more trace{(more == 1 ? "" : "s")}" : "");
            }
        }
    }

    internal sealed class StepInfo
    {
        public List<Frame> Frames { get; } = new();
        public int Via { get; set; }
        public int? ThrowDepth { get; set; }
    }

    // ---------------------------------------------------------------------- reading the text

    // As the viewer's regular expressions: \w and \d are ASCII there.

    /// <summary>
    /// <c>at Ns.Type.Method(Int32 id) in /src/File.cs:line 42</c>, in any language: one word for "at", one for "in", one for
    /// "line". Mono's <c>at Ns.Type.Method (System.Int32 id) [0x00012] in /src/File.cs:42</c> too.
    /// </summary>
    private static readonly Regex FramePattern = new(@"^\s*\S+\s+([^\s(]+) ?\(([^()]*)\)(\+[A-Za-z0-9_]+\(\))?(?:\s*\[0x[0-9A-Fa-f]+\])?(?:\s+\S+\s+(.+):(?:\S+\s+)?([0-9]+))?\s*(<---)?$", RegexOptions.CultureInvariant);

    /// <summary><c>System.InvalidOperationException: message</c>, after a log's prefix too.</summary>
    private static readonly Regex Header = new(@"(?:^|\s)((?:[A-Za-z_][A-Za-z0-9_]*[.+])+[A-Za-z0-9_]*Exception(?:`[0-9]+)?)(?::(?:\s(.*))?)?$", RegexOptions.CultureInvariant);

    /// <summary>An inner exception after <c> ---> </c>: <c>Ns.FooException: …</c>, <c>(Inner Exception #1) Ns.FooException: …</c>.</summary>
    private static readonly Regex InnerHeader = new(@"^(?:\(Inner Exception #[0-9]+\)\s*)?((?:[A-Za-z_][A-Za-z0-9_]*[.+])+[A-Za-z0-9_]*Exception(?:`[0-9]+)?)(?::(?:\s(.*))?)?$", RegexOptions.CultureInvariant);

    /// <summary>Where an inner exception starts: on a line of its own (.NET), or on the header line of the outer one (.NET Framework).</summary>
    private static readonly Regex InnerArrow = new(@"\s*--->\s*", RegexOptions.CultureInvariant);

    /// <summary><c>--- End of inner exception stack trace ---</c>, <c>--- End of stack trace from previous location ---</c> (localized too).</summary>
    private static readonly Regex Separator = new(@"^\s*---\s*(.*?)\s*---$", RegexOptions.CultureInvariant);

    /// <summary>The words for "inner" in the separator that ends an inner exception (English, German, Polish, French / Spanish / Italian, Russian, Japanese / Chinese, Korean).</summary>
    private static readonly Regex InnerEnd = new("inner|innere|wewn|intern|внутрен|内部|내부", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly Regex LineBreak = new("\r?\n");
    private static readonly Regex RuntimeLambda = new("^lambda_method[0-9]*$");
    private static readonly Regex TrailingArrow = new(@"\s*<---$");
    private const int MaxMessageLines = 40;

    /// <summary>The exceptions of a text, in the order they appear, with their frames from the top (where it was thrown) down.</summary>
    public static List<TraceException> Parse(string? text)
    {
        var exceptions = new List<TraceException>();
        var stack = new List<TraceException>(); // open exceptions, the innermost last
        var boundary = false;
        var messageLines = 0;

        TraceException Open(string? type, string message, bool inner)
        {
            var parent = inner && stack.Count > 0 ? stack[^1] : null;
            var e = new TraceException { Index = exceptions.Count, Type = type, Message = message, Parent = parent?.Index, Depth = parent != null ? parent.Depth + 1 : 0 };
            exceptions.Add(e);
            if (parent == null) stack.Clear();
            stack.Add(e);
            boundary = false;
            messageLines = 0;
            return e;
        }

        foreach (var raw in LineBreak.Split(text ?? ""))
        {
            var line = TrimEnd(raw);
            if (Trim(line).Length == 0) continue;

            var frame = FramePattern.Match(line);
            // A method has a type (`Ns.Type.Method`); only the methods the runtime makes have none (ASP.NET's `lambda_method12`).
            if (frame.Success && (frame.Groups[1].Value.Contains('.') || RuntimeLambda.IsMatch(frame.Groups[1].Value)))
            {
                var current = stack.Count > 0 ? stack[^1] : Open(null, "", false);
                var file = frame.Groups[4].Success && !frame.Groups[4].Value.StartsWith('<') ? frame.Groups[4].Value : null; // Mono's <filename unknown>
                current.Frames.Add(new Frame
                {
                    Index = current.Frames.Count,
                    Exception = current.Index,
                    Text = TrailingArrow.Replace(Trim(line), ""),
                    Method = frame.Groups[1].Value,
                    Params = frame.Groups[2].Value,
                    StateMachine = frame.Groups[3].Success,
                    File = file,
                    Line = file != null && int.TryParse(frame.Groups[5].Value, out var number) ? number : 0,
                    Boundary = boundary,
                });
                boundary = false;
                if (frame.Groups[6].Success && stack.Count > 1) stack.RemoveAt(stack.Count - 1);
                continue;
            }

            var separator = Separator.Match(line);
            if (separator.Success)
            {
                if (InnerEnd.IsMatch(separator.Groups[1].Value))
                {
                    if (stack.Count > 1) stack.RemoveAt(stack.Count - 1);
                }
                else
                {
                    boundary = true;
                }

                continue;
            }

            var headers = ReadHeaders(line);
            var top = stack.Count > 0 ? stack[^1] : null;
            if (headers != null && (headers[0].Inner || top == null || top.Frames.Count > 0))
            {
                foreach (var h in headers) Open(h.Type, h.Message, h.Inner);
                continue;
            }

            // A message over several lines: what follows the header up to the first frame.
            if (top != null && top.Type != null && top.Frames.Count == 0)
            {
                if (messageLines < MaxMessageLines) top.Message += (top.Message.Length > 0 ? "\n" : "") + Trim(line);
                messageLines++;
            }
            else if (top != null && top.Frames.Count > 0)
            {
                // Other text after the frames (a log's next entry): what comes next is another trace.
                stack.Clear();
                boundary = false;
            }
        }

        return exceptions;
    }

    private sealed class HeaderLine(string type, string message, bool inner)
    {
        public string Type { get; } = type;
        public string Message { get; set; } = message;
        public bool Inner { get; } = inner;
    }

    /// <summary>The exceptions a header line opens: <c>Outer: a</c>, <c> ---> Inner: b</c>, <c>Outer: a ---> Inner: b ---> Innermost: c</c>.</summary>
    private static List<HeaderLine>? ReadHeaders(string line)
    {
        var chunks = InnerArrow.Split(line);
        var headers = new List<HeaderLine>();
        for (var i = 0; i < chunks.Length; i++)
        {
            var chunk = Trim(chunks[i]);
            if (i == 0 && chunk.Length == 0) continue;
            var inner = i > 0;
            var m = (inner ? InnerHeader : Header).Match(chunk);
            if (m.Success) headers.Add(new HeaderLine(m.Groups[1].Value, Trim(m.Groups[2].Value), inner));
            else if (headers.Count > 0) headers[^1].Message += " ---> " + chunk;
            else return null;
        }

        return headers.Count > 0 ? headers : null;
    }

    /// <summary>What a frame's method is, with the names the compiler makes taken back to the member they belong to.</summary>
    /// <returns>segments: the type's name and the member's (several when the member implements an interface explicitly); member: how it reads (<c>Totals</c>, <c>.ctor</c>)</returns>
    public static (List<string> Segments, string Member, string? Note) DecodeMethod(string method, bool stateMachine = false)
    {
        var name = GenericArguments.Replace(method, ""); // Get[TKey]
        string? special = null;
        foreach (var ctor in new[] { "..cctor", "..ctor" })
        {
            if (name.EndsWith(ctor, StringComparison.Ordinal))
            {
                special = ctor[1..];
                name = name[..^ctor.Length];
                break;
            }
        }

        var segments = SplitDots(name.Replace('+', '.'));
        if (special != null) segments.Add(special);
        var machine = stateMachine;
        var lambda = false;
        string? local = null;
        for (var changed = true; changed && segments.Count > 1;)
        {
            changed = false;
            var last = segments[^1];
            Match m;
            if (last == "MoveNext" && StateMachineName.IsMatch(segments[^2]))
            {
                // <PlaceAsync>d__4.MoveNext, <<Run>b__2_0>d.MoveNext: the state machine of an async method or an iterator
                segments.RemoveAt(segments.Count - 1);
                var state = segments[^1];
                segments.RemoveAt(segments.Count - 1);
                segments.Add(state[1..state.LastIndexOf('>')]);
                machine = true;
                changed = true;
            }
            else if ((m = LambdaName.Match(last)).Success)
            {
                // <>c.<Totals>b__3_0, <>c__DisplayClass4_0.<Capture>b__0: a lambda (its closure class goes too)
                segments.RemoveAt(segments.Count - 1);
                if (segments.Count > 0 && ClosureName.IsMatch(segments[^1])) segments.RemoveAt(segments.Count - 1);
                segments.Add(m.Groups[1].Value);
                lambda = true;
                changed = true;
            }
            else if ((m = LocalFunctionName.Match(last)).Success)
            {
                // <WithLocal>g__Check|5_0: a local function
                segments.RemoveAt(segments.Count - 1);
                segments.Add(m.Groups[1].Value);
                local ??= m.Groups[2].Value;
                changed = true;
            }
        }

        var member = segments.Count > 0 ? segments[^1] : method;
        var kind = local != null ? $"local function {local}" : lambda ? (machine ? "async lambda" : "lambda") : machine ? "async or iterator" : null;
        var note = kind != null ? $"{kind} in {Readable(member)}" : special == ".cctor" ? "static constructor" : null;
        return (segments, member, note);
    }

    private static readonly Regex GenericArguments = new(@"\[[^\]]*\]$");
    private static readonly Regex StateMachineName = new("^<.+>d(__[A-Za-z0-9_]+)?$");
    private static readonly Regex LambdaName = new("^<(.+)>b__[A-Za-z0-9_]+$");
    private static readonly Regex ClosureName = new("^<>c(__DisplayClass[A-Za-z0-9_]+)?$");
    private static readonly Regex LocalFunctionName = new(@"^<(.+)>g__([^|]+)\|[A-Za-z0-9_]+$");

    private static string Readable(string member) => member switch
    {
        "<Main>$" => "top-level statements",
        ".ctor" => "constructor",
        ".cctor" => "static constructor",
        _ => member,
    };

    /// <summary>Splits at dots outside <c>&lt;…&gt;</c>: <c>Program.&lt;&gt;c.&lt;&lt;Main&gt;$&gt;b__0_1</c> → Program, &lt;&gt;c, &lt;&lt;Main&gt;$&gt;b__0_1.</summary>
    private static List<string> SplitDots(string name)
    {
        var parts = new List<string>();
        var depth = 0;
        var start = 0;
        for (var i = 0; i < name.Length; i++)
        {
            var c = name[i];
            if (c == '<') depth++;
            else if (c == '>' && depth > 0) depth--;
            else if (c == '.' && depth == 0)
            {
                parts.Add(name[start..i]);
                start = i + 1;
            }
        }

        parts.Add(name[start..]);
        return parts.Where(p => p.Length > 0).ToList();
    }

    // ---------------------------------------------------------------------- finding the frames on the map

    private sealed record Candidate(GraphNode Node, char Kind, List<string> Params);

    private readonly GraphIndex _index;

    /// <summary>Types by their name (the doc-id without <c>T:</c>, an assembly suffix or a file-local mark).</summary>
    private readonly Dictionary<string, List<GraphNode>> _types = new(StringComparer.Ordinal);

    /// <summary>Members by type and name.</summary>
    private readonly Dictionary<string, Dictionary<string, List<Candidate>>> _members = new(StringComparer.Ordinal);

    /// <summary>Members and types by file name (lower case).</summary>
    private readonly Dictionary<string, List<GraphNode>> _files = new(StringComparer.Ordinal);

    private static readonly Regex AssemblySuffix = new("@[^@]*$");
    private static readonly Regex MemberAssemblySuffix = new("@[^@()]*$");
    private static readonly Regex FileLocal = new("~[^.]*");
    private static readonly Regex GenericArity = new("``[0-9]+$");
    private static readonly Regex MemberId = new("^[MPEF]:");

    public StackTraceMap(GraphIndex index)
    {
        _index = index;
        foreach (var node in index.Graph.Nodes)
        {
            if (node.External) continue;
            var level = NodeLevels.Of(node);
            // As the viewer's model: a parent that is not on the map is none.
            var parent = node.Parent != null && index.Node(node.Parent) != null ? node.Parent : null;
            if (level == NodeLevels.Type && node.Id.StartsWith("T:", StringComparison.Ordinal))
            {
                var key = FileLocal.Replace(AssemblySuffix.Replace(node.Id[2..], ""), "");
                Add(_types, key, node);
            }
            else if (level == NodeLevels.Member && MemberId.IsMatch(node.Id) && parent != null && parent.StartsWith("T:", StringComparison.Ordinal))
            {
                var body = AssemblySuffix.Replace(parent[2..], "");
                var rest = MemberAssemblySuffix.Replace(node.Id[2..], "");
                if (!rest.StartsWith(body + ".", StringComparison.Ordinal)) continue;
                var tail = rest[(body.Length + 1)..];
                var paren = tail.IndexOf('(');
                var name = GenericArity.Replace(paren < 0 ? tail : tail[..paren], "");
                if (!_members.TryGetValue(parent, out var byName)) _members[parent] = byName = new Dictionary<string, List<Candidate>>(StringComparer.Ordinal);
                List<string> parameters;
                if (paren < 0)
                {
                    parameters = new List<string>();
                }
                else
                {
                    var close = tail.LastIndexOf(')');
                    var end = close < 0 ? tail.Length - 1 : close;
                    parameters = DocParams(end > paren + 1 ? tail[(paren + 1)..end] : "");
                }

                Add(byName, name, new Candidate(node, node.Id[0], parameters));
            }

            if (node.Location?.File is { Length: > 0 } file && level is NodeLevels.Member or NodeLevels.Type) Add(_files, BaseName(file), node);
        }
    }

    /// <summary>The parameters of a doc-id, each as the last part of its type's name (<c>*</c> for a generic parameter).</summary>
    private static List<string> DocParams(string list)
    {
        var result = new List<string>();
        if (list.Length == 0) return result;
        var depth = 0;
        var start = 0;
        for (var i = 0; i <= list.Length; i++)
        {
            var c = i < list.Length ? list[i] : '\0';
            if (i < list.Length && c is '{' or '[') depth++;
            else if (i < list.Length && c is '}' or ']') depth--;
            else if (c == ',' && depth == 0 || i == list.Length)
            {
                // Greedy, so one match takes all of them: System.Collections.Generic.List{System.Int32} → List.
                result.Add(ParamType(Brackets.Replace(Braces.Replace(list[start..i], ""), "")));
                start = i + 1;
            }
        }

        return result;
    }

    private static readonly Regex Braces = new(@"\{.*\}");
    private static readonly Regex Brackets = new(@"\[.*\]");

    /// <summary>The parameters of a frame (<c>Int32 id, Task&amp; slot</c>), as the last part of each type's name.</summary>
    private static List<string> FrameParams(string list) =>
        Trim(list).Length > 0 ? list.Split(',').Select(p => ParamType(Whitespace.Split(Trim(p))[0])).ToList() : new List<string>();

    private static readonly Regex Whitespace = new(@"\s+");
    private static readonly Regex Decorations = new("[@&*]");
    private static readonly Regex Arity = new("`+[0-9]+$");
    private static readonly Regex GenericParameter = new("^`+[0-9]+$");
    private static readonly Regex NameParts = new("[.+]");

    private static string ParamType(string type)
    {
        var plain = Trim(Arity.Replace(Decorations.Replace(type, "").Replace("[]", ""), ""));
        if (GenericParameter.IsMatch(Trim(type)) || plain.Length == 0) return "*";
        return NameParts.Split(plain)[^1].ToLowerInvariant();
    }

    /// <summary>How many trailing parts of two paths are the same (0: not even the file name).</summary>
    private static int PathMatch(string a, string b)
    {
        var x = a.Replace('\\', '/').ToLowerInvariant().Split('/').Where(p => p.Length > 0).ToArray();
        var y = b.Replace('\\', '/').ToLowerInvariant().Split('/').Where(p => p.Length > 0).ToArray();
        var n = 0;
        while (n < x.Length && n < y.Length && x[x.Length - 1 - n] == y[y.Length - 1 - n]) n++;
        return n;
    }

    private static string BaseName(string path) => path.Replace('\\', '/').ToLowerInvariant().Split('/')[^1];

    private static bool Contains(GraphNode node, int line) => node.Location is { } loc && line >= loc.Line && line <= loc.EndLine;

    /// <summary>The names a member can have on the map: <c>.ctor</c> is <c>#ctor</c>, <c>get_Total</c> the property <c>Total</c>, an explicit <c>Ns.IFoo.Run</c> is <c>Ns#IFoo#Run</c>.</summary>
    private static List<(string Name, char Kind)> MemberNames(List<string> parts)
    {
        var last = parts[^1];
        var prefix = string.Concat(parts.Take(parts.Count - 1).Select(p => p + "#"));
        if (parts.Count == 1)
        {
            if (last == ".ctor") return new() { ("#ctor", 'M') };
            if (last == ".cctor") return new() { ("#cctor", 'M') };
            if (last == "<Main>$") return new() { ("{Main}$", 'M') };
        }

        var names = new List<(string, char)>();
        var accessor = Accessor.Match(last);
        if (accessor.Success) names.Add((prefix + accessor.Groups[2].Value, accessor.Groups[1].Value is "add" or "remove" ? 'E' : 'P'));
        names.Add((prefix + last, 'M'));
        return names;
    }

    private static readonly Regex Accessor = new("^(get|set|init|add|remove)_(.+)$");
    private static readonly Regex TrailingDigits = new("[0-9]+$");

    /// <summary>Finds the node of the map a frame ran in and sets its status, node, note, group and whether its line is outside the node.</summary>
    private void Match(Frame frame)
    {
        var (segments, member, note) = DecodeMethod(frame.Method, frame.StateMachine);
        frame.Group = segments.Count > 1 ? string.Join(".", segments.Take(Math.Min(2, segments.Count - 1))) : TrailingDigits.Replace(member, "");

        void Result(string status, GraphNode? node)
        {
            frame.Status = status;
            frame.Node = node;
            frame.Note = node != null ? note : null;
            frame.LineOutside = status == "code" && LineOutside(node, frame);
        }

        for (var k = segments.Count - 1; k >= 1; k--)
        {
            if (!_types.TryGetValue(string.Join(".", segments.Take(k)), out var types)) continue;
            // The same type in two assemblies: the one in the frame's file.
            var ordered = frame.File != null ? types.OrderByDescending(t => FileScore(t, frame)).ToList() : types;
            foreach (var candidate in ordered)
            {
                if (PickMember(candidate, segments.Skip(k).ToList(), frame) is { } found)
                {
                    Result("code", found);
                    return;
                }
            }

            // Not a member of its own: a static constructor runs the field initializers, a renamed method still holds its
            // line. The member of the type on the frame's line, else the type. (A constructor that is not written: the type.)
            var type = ordered[0];
            var inType = member == ".ctor" ? null : ByFile(frame, n => n.Parent == type.Id);
            Result("code", inType ?? type);
            return;
        }

        if (frame.File != null && frame.Line != 0 && ByFile(frame, _ => true) is { } byFile)
        {
            Result("file", byFile);
            return;
        }

        Result(frame.File != null ? "missing" : "outside", null);
    }

    private static int FileScore(GraphNode node, Frame frame) => node.Location?.File is { Length: > 0 } file && frame.File != null ? PathMatch(file, frame.File) : 0;

    private GraphNode? PickMember(GraphNode type, List<string> parts, Frame frame)
    {
        if (!_members.TryGetValue(type.Id, out var byName)) return null;
        var parameters = FrameParams(frame.Params);
        foreach (var (name, kind) in MemberNames(parts))
        {
            var candidates = (byName.GetValueOrDefault(name) ?? new List<Candidate>()).Where(c => c.Kind == kind).ToList();
            if (candidates.Count == 0) continue;
            GraphNode? best = null;
            var bestScore = -1;
            foreach (var c in candidates)
            {
                var sameCount = c.Kind != 'M' || c.Params.Count == parameters.Count;
                var same = 0;
                if (sameCount && c.Kind == 'M')
                {
                    for (var i = 0; i < parameters.Count; i++)
                    {
                        if (c.Params[i] == "*" || c.Params[i] == parameters[i]) same++;
                    }
                }

                var inside = frame.Line != 0 && FileScore(c.Node, frame) > 0 && Contains(c.Node, frame.Line) ? 1 : 0;
                var score = (sameCount ? 1000 : 0) + same * 10 + inside;
                if (score > bestScore)
                {
                    best = c.Node;
                    bestScore = score;
                }
            }

            return best;
        }

        return null;
    }

    /// <summary>The innermost member (or type) whose file ends like the frame's and whose lines hold the frame's line.</summary>
    private GraphNode? ByFile(Frame frame, Func<GraphNode, bool> accept)
    {
        if (frame.File == null || frame.Line == 0) return null;
        GraphNode? best = null;
        (int Path, int Member, int Span)? bestKey = null;
        foreach (var node in _files.GetValueOrDefault(BaseName(frame.File)) ?? new List<GraphNode>())
        {
            if (!accept(node) || !Contains(node, frame.Line)) continue;
            var loc = node.Location!;
            var key = (PathMatch(loc.File, frame.File), NodeLevels.IsMember(node) ? 1 : 0, -(loc.EndLine - loc.Line));
            if (bestKey is not { } b || key.Item1 > b.Path || key.Item1 == b.Path && (key.Item2 > b.Member || key.Item2 == b.Member && key.Item3 > b.Span))
            {
                best = node;
                bestKey = key;
            }
        }

        return best;
    }

    private static bool LineOutside(GraphNode? node, Frame frame) =>
        frame.Line != 0 && node?.Location != null && FileScore(node, frame) > 0 && !Contains(node, frame.Line);

    // ---------------------------------------------------------------------- the chain

    /// <summary>Reads a stack trace and lays it out on the map.</summary>
    public Trace Build(string? text)
    {
        var exceptions = Parse(text);
        foreach (var frame in exceptions.SelectMany(e => e.Frames)) Match(frame);

        var childrenOf = exceptions.Where(e => e.Parent != null).ToLookup(e => e.Parent!.Value);
        var roots = new List<Root>();
        var infos = new Dictionary<CallFlow.Step, StepInfo>(ReferenceEqualityComparer.Instance);
        var throwSites = new List<string>();
        var wrapSites = new List<string>();
        bool HasCode(TraceException e) => e.Frames.Any(f => f.Node != null) || childrenOf[e.Index].Any(HasCode);
        static void AddOnce(List<string> list, string id)
        {
            if (!list.Contains(id)) list.Add(id);
        }

        // Steps of one exception, from its last frame up: one per method (its lambdas and iterators are the method too).
        List<CallFlow.Step> ChainOf(TraceException e)
        {
            var steps = new List<CallFlow.Step>();
            var outside = 0;
            for (var i = e.Frames.Count - 1; i >= 0; i--)
            {
                var frame = e.Frames[i];
                if (frame.Node == null)
                {
                    outside++;
                    continue;
                }

                if (steps.Count > 0 && ReferenceEquals(steps[^1].Node, frame.Node))
                {
                    var info = infos[steps[^1]];
                    info.Frames.Add(frame);
                    info.Via += outside;
                }
                else
                {
                    var step = new CallFlow.Step { Id = frame.Node.Id, Node = frame.Node, Line = frame.Line };
                    var info = new StepInfo { Via = outside };
                    info.Frames.Add(frame);
                    infos[step] = info;
                    steps.Add(step);
                }

                outside = 0;
            }

            return steps;
        }

        // The chain continues from `at` (the deepest step of the exception around it); `path` holds the ids above.
        void Place(TraceException e, CallFlow.Step? at, HashSet<string> path)
        {
            var steps = ChainOf(e);
            var tip = at;
            foreach (var step in steps)
            {
                if (tip != null && ReferenceEquals(tip.Node, step.Node))
                {
                    // The method that caught the inner exception and threw the outer one: the same step.
                    infos[tip].Frames.AddRange(infos[step].Frames);
                    infos.Remove(step);
                    continue;
                }

                if (path.Contains(step.Id)) step.Recursive = true;
                path.Add(step.Id);
                if (tip != null) tip.Children.Add(step);
                else roots.Add(new Root(step, $"{e.Name} · {CallFlow.CallLabel(step.Node)}", e));
                tip = step;
            }

            // Where it was thrown, as far as the code goes: red; where an exception that wraps another was thrown: orange.
            // A step notes the innermost exceptions thrown there.
            var inner = childrenOf[e.Index].ToList();
            if (tip != null && steps.Count > 0)
            {
                var name = e.Type != null ? e.Name : "exception";
                var info = infos[tip];
                if (info.ThrowDepth == e.Depth)
                {
                    if (!tip.Throws!.Split(", ").Contains(name)) tip.Throws += ", " + name;
                }
                else if (!(info.ThrowDepth > e.Depth))
                {
                    tip.Throws = name;
                    info.ThrowDepth = e.Depth;
                }

                AddOnce(inner.Any(HasCode) ? wrapSites : throwSites, tip.Id);
            }

            foreach (var child in inner) Place(child, tip, new HashSet<string>(path, StringComparer.Ordinal));
        }

        foreach (var e in exceptions.Where(e => e.Parent == null)) Place(e, null, new HashSet<string>(StringComparer.Ordinal));
        wrapSites.RemoveAll(throwSites.Contains);

        var trace = new Trace(exceptions, roots, infos);
        trace.ThrowSites.AddRange(throwSites);
        trace.WrapSites.AddRange(wrapSites);
        void Visit(CallFlow.Step step, int depth)
        {
            if (!trace.DepthOf.TryGetValue(step.Id, out var known))
            {
                trace.Methods.Add(step.Node);
                trace.DepthOf[step.Id] = depth;
            }
            else if (depth < known)
            {
                trace.DepthOf[step.Id] = depth;
            }

            foreach (var child in step.Children) Visit(child, depth + 1);
        }

        foreach (var root in roots) Visit(root.Step, 0);
        var types = trace.Methods.Select(n => (_index.AncestorsAndSelf(n).FirstOrDefault(NodeLevels.IsType) ?? n).Id).Distinct(StringComparer.Ordinal).Count();
        trace.Stats = new TraceStats(
            exceptions.Count,
            exceptions.Sum(e => e.Frames.Count),
            exceptions.Sum(e => e.Frames.Count(f => f.Node != null)),
            trace.Methods.Count,
            types,
            trace.DepthOf.Count == 0 ? 0 : Math.Max(0, trace.DepthOf.Values.Max()));
        return trace;
    }

    // ---------------------------------------------------------------------- text

    /// <summary>The trace as plain text, one line per frame: what the golden files hold (Golden/traces.mjs writes the viewer's).</summary>
    public static string TraceText(Trace trace)
    {
        var sb = new StringBuilder();
        foreach (var e in trace.Exceptions)
        {
            sb.Append($"exception {e.Index} {e.Type ?? "-"} parent {(e.Parent?.ToString() ?? "-")} depth {e.Depth}: {e.Message.Replace("\n", " / ")}\n");
            foreach (var f in e.Frames)
            {
                var flags = string.Join(" ", new[] { f.Boundary ? "after-boundary" : null, f.LineOutside ? "line-outside" : null }.Where(x => x != null));
                sb.Append($"  #{f.Index} {f.Status} {f.Node?.Id ?? "-"} | {f.Note ?? "-"} | {f.Group} | {(f.Line != 0 ? f.Line.ToString() : "-")}{(flags.Length > 0 ? " | " + flags : "")}\n");
            }
        }

        var s = trace.Stats;
        sb.Append($"frames {s.Frames}, in code {s.InCode}, methods {s.Methods}, types {s.Types}, depth {s.Depth}\n");
        sb.Append($"throws: {(trace.ThrowSites.Count > 0 ? string.Join(", ", trace.ThrowSites) : "-")}\n");
        sb.Append($"wraps: {(trace.WrapSites.Count > 0 ? string.Join(", ", trace.WrapSites) : "-")}\n");
        return sb.ToString();
    }

    /// <summary>
    /// Where a frame ran, in the map's paths: the node's file with the frame's line when the trace names that file and the
    /// node's lines hold it, else where the node is declared; the trace's own file and line for a frame not on the map.
    /// </summary>
    public static CodeRef? Where(Frame frame)
    {
        if (frame.Node is { } node)
        {
            if (node.Location is not { } loc) return null;
            return new CodeRef(loc.File, frame.Line != 0 && FileScore(node, frame) > 0 && Contains(node, frame.Line) ? frame.Line : loc.Line);
        }

        return frame.File != null ? new CodeRef(frame.File, frame.Line) : null;
    }

    /// <summary>How a frame reads in a list: the method with its class (<c>OrderService.Place</c>), else the frame's method without its namespace.</summary>
    public string FrameLabel(Frame frame)
    {
        if (frame.Node is { } node)
        {
            var owner = _index.AncestorsAndSelf(node).FirstOrDefault(n => OwnerKinds.Contains(n.Kind)) ?? _index.AncestorsAndSelf(node).FirstOrDefault(NodeLevels.IsType);
            return owner != null && owner != node ? $"{owner.Name}.{node.Name}" : node.Name;
        }

        var (segments, _, _) = DecodeMethod(frame.Method, frame.StateMachine);
        return string.Join(".", segments.Skip(Math.Max(0, segments.Count - 2)));
    }

    /// <summary>The kinds of the viewer's owners (a member's class, TypeScript classes included).</summary>
    private static readonly HashSet<string> OwnerKinds = new(StringComparer.Ordinal)
    {
        NodeKinds.Class, NodeKinds.Interface, NodeKinds.Struct, NodeKinds.Record, NodeKinds.RecordStruct, NodeKinds.Enum, NodeKinds.Delegate,
    };

    // JavaScript's String.prototype.trim: its white space, not char.IsWhiteSpace (U+FEFF is, U+0085 is not).
    private static readonly char[] JsSpace =
    {
        ' ', '\t', '\n', '\v', '\f', '\r', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007',
        '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff',
    };

    private static string Trim(string text) => text.Trim(JsSpace);

    private static string TrimEnd(string text) => text.TrimEnd(JsSpace);

    private static void Add<T>(Dictionary<string, List<T>> map, string key, T value)
    {
        if (!map.TryGetValue(key, out var list)) map[key] = list = new List<T>();
        list.Add(value);
    }
}
