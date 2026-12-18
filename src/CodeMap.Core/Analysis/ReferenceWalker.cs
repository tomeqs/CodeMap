using CodeMap.Model;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Operations;

namespace CodeMap.Analysis;

/// <summary>
/// Walks a piece of syntax (signature, body, initializer...) and records every symbol it references
/// as an edge from the current source node. <see cref="Context"/> decides how plain type references
/// are classified (holds / returns / accepts / injects / uses).
/// </summary>
internal sealed class ReferenceWalker : CSharpSyntaxWalker
{
    private readonly GraphBuilder _builder;
    private readonly SemanticModel _model;
    private string? _source;
    private INamedTypeSymbol? _selfType;
    /// <summary>Inside nameof(...): names are only mentioned, nothing is called or read.</summary>
    private bool _inNameof;

    public ReferenceWalker(GraphBuilder builder, SemanticModel model) : base(SyntaxWalkerDepth.Node)
    {
        _builder = builder;
        _model = model;
    }

    public string Context { get; private set; } = EdgeKinds.Uses;

    /// <summary>File being walked, relative to the source root (for DI registration locations).</summary>
    public string RelativePath { get; init; } = "";

    /// <summary>Walking a generated file left off the map: its lines are not in the file of the type its edges come from.</summary>
    public bool WithoutLines { get; init; }

    public void Walk(SyntaxNode? node, string? sourceKey, INamedTypeSymbol? selfType, string context)
    {
        if (node == null || sourceKey == null) return;
        var (previousSource, previousSelf, previousContext) = (_source, _selfType, Context);
        (_source, _selfType, Context) = (sourceKey, selfType, context);
        try
        {
            Visit(node);
        }
        finally
        {
            (_source, _selfType, Context) = (previousSource, previousSelf, previousContext);
        }
    }

    public void Walk<T>(SyntaxList<T> nodes, string? sourceKey, INamedTypeSymbol? selfType, string context) where T : SyntaxNode
    {
        foreach (var node in nodes) Walk(node, sourceKey, selfType, context);
    }

    // ------------------------------------------------------------------ names

    public override void VisitIdentifierName(IdentifierNameSyntax node) => HandleName(node);

    public override void VisitGenericName(GenericNameSyntax node)
    {
        HandleName(node);
        // ICommandHandler<PlaceOrder, Result> injects the handler, it merely *uses* its type arguments.
        if (Context == EdgeKinds.Injects) WithContext(EdgeKinds.Uses, () => base.VisitGenericName(node));
        else base.VisitGenericName(node);
    }

    private void HandleName(SimpleNameSyntax node)
    {
        // Argument names (Foo(count: 3), tuple element names) name parameters, not members; the names of a
        // property pattern (`is { Status: ... }`) do read the property.
        if (node.IsVar || node.Parent is NameColonSyntax { Parent: ArgumentSyntax or AttributeArgumentSyntax }) return;
        var symbol = GetSymbol(node);
        if (_inNameof && symbol is not (INamedTypeSymbol or IAliasSymbol)) return;

        // A using alias resolves to the type it stands for; a name that is not the type's own may be one.
        if (symbol is ITypeSymbol aliased && node is IdentifierNameSyntax identifier && identifier.Identifier.ValueText != aliased.Name
            && _model.GetAliasInfo(identifier) != null)
        {
            AddAliased(aliased, Context, head: !IsSpecialTypePosition(node));
            return;
        }

        switch (symbol)
        {
            case null:
                return;
            case IAliasSymbol alias:
                // The type of a `new`, an attribute or a catch is recorded elsewhere; its type arguments are not.
                if (alias.Target is ITypeSymbol aliasType) AddAliased(aliasType, Context, head: !IsSpecialTypePosition(node));
                return;
            case INamedTypeSymbol type:
                if (IsSpecialTypePosition(node)) return;
                AddTypeEdge(type, Context);
                return;
            case IMethodSymbol method:
                if (method.MethodKind is MethodKind.LocalFunction or MethodKind.AnonymousFunction or MethodKind.Constructor
                    or MethodKind.StaticConstructor or MethodKind.LambdaMethod) return;
                AddMemberEdge(method, EdgeKinds.Calls, node);
                return;
            case IPropertySymbol property:
                AddMemberEdge(property, EdgeKinds.Accesses);
                return;
            case IFieldSymbol field:
                if (field.ContainingType?.TypeKind == TypeKind.Enum)
                {
                    // Status.Paid: the name of the enum on the left is the use already.
                    if (!IsQualified(node)) AddTypeEdge(field.ContainingType, EdgeKinds.Uses);
                    return;
                }

                AddMemberEdge(field, EdgeKinds.Accesses);
                return;
            case IEventSymbol @event:
                AddMemberEdge(@event, IsSubscription(node) ? EdgeKinds.Subscribes : EdgeKinds.Accesses);
                return;
        }
    }

    // ------------------------------------------------------------------ special expressions

    public override void VisitInvocationExpression(InvocationExpressionSyntax node)
    {
        // nameof(GetById) mentions the method, it does not call it: only the types in it count, as plain uses.
        if (node.Expression is IdentifierNameSyntax { Identifier.ValueText: "nameof" } && _model.GetSymbolInfo(node.Expression).Symbol == null)
        {
            var previous = _inNameof;
            _inNameof = true;
            try { WithContext(EdgeKinds.Uses, () => Visit(node.ArgumentList)); }
            finally { _inNameof = previous; }
            return;
        }

        if (DiRegistrationDetector.TryDetect(node, _model) is { } registration)
        {
            // The line of the method name, not of the start of the call: in a fluent chain spread over
            // several lines, every call starts where the chain starts.
            var name = DiRegistrationDetector.MethodName(node)!;
            _builder.AddRegistration(registration, _source, new SourceLocation
            {
                File = RelativePath,
                Line = name.GetLocation().GetLineSpan().StartLinePosition.Line + 1,
                EndLine = node.GetLocation().GetLineSpan().EndLinePosition.Line + 1,
            }, name.SpanStart);
        }

        base.VisitInvocationExpression(node);
    }

    public override void VisitObjectCreationExpression(ObjectCreationExpressionSyntax node)
    {
        HandleCreation(node);
        base.VisitObjectCreationExpression(node);
    }

    public override void VisitImplicitObjectCreationExpression(ImplicitObjectCreationExpressionSyntax node)
    {
        HandleCreation(node);
        base.VisitImplicitObjectCreationExpression(node);
    }

    private void HandleCreation(ExpressionSyntax node)
    {
        var constructor = GetSymbol(node) as IMethodSymbol;
        var type = _model.GetTypeInfo(node).Type ?? constructor?.ContainingType;
        var parent = node.Parent;
        while (parent is ParenthesizedExpressionSyntax) parent = parent.Parent;
        var kind = parent is ThrowStatementSyntax or ThrowExpressionSyntax ? EdgeKinds.Throws : EdgeKinds.Instantiates;
        AddTypeEdge(type, kind, kind == EdgeKinds.Instantiates ? node : null);
        if (kind == EdgeKinds.Instantiates) AddConstructorCall(constructor, node);
    }

    // `: this(...)`, `: base(...)` and the base of a primary constructor (`class Cat(string name) : Animal(name)`).
    public override void VisitConstructorInitializer(ConstructorInitializerSyntax node)
    {
        AddConstructorCall(GetSymbol(node) as IMethodSymbol, node);
        base.VisitConstructorInitializer(node);
    }

    public override void VisitPrimaryConstructorBaseType(PrimaryConstructorBaseTypeSyntax node)
    {
        AddConstructorCall(GetSymbol(node) as IMethodSymbol, node);
        Visit(node.ArgumentList); // the base type itself is the type's "inherits"
    }

    /// <summary>A call to a constructor written in the code; a primary or implicit one has no node, its type is the creation.</summary>
    private void AddConstructorCall(IMethodSymbol? constructor, SyntaxNode at)
    {
        if (constructor is not { MethodKind: MethodKind.Constructor } || _inNameof || !_builder.IsInternal(constructor)) return;
        if (!constructor.DeclaringSyntaxReferences.Any(r => r.GetSyntax() is ConstructorDeclarationSyntax)) return;
        AddMemberEdge(constructor, EdgeKinds.Calls, at);
    }

    // ------------------------------------------------------------------ members reached without their name

    public override void VisitElementAccessExpression(ElementAccessExpressionSyntax node)
    {
        AddElementAccess(node, node.ArgumentList);
        base.VisitElementAccessExpression(node);
    }

    public override void VisitElementBindingExpression(ElementBindingExpressionSyntax node)
    {
        AddElementAccess(node, node.ArgumentList);
        base.VisitElementBindingExpression(node);
    }

    public override void VisitImplicitElementAccess(ImplicitElementAccessSyntax node)
    {
        AddElementAccess(node, node.ArgumentList);
        base.VisitImplicitElementAccess(node);
    }

    /// <summary><c>x[i]</c> reads or writes the indexer; <c>x[^1]</c>, <c>x[a..b]</c> on a type without one for them use Length or Count, and the int indexer or Slice.</summary>
    private void AddElementAccess(ExpressionSyntax node, BracketedArgumentListSyntax arguments)
    {
        if (_inNameof) return;
        if (arguments.Arguments.Any(a => a.Expression is RangeExpressionSyntax || a.Expression.IsKind(SyntaxKind.IndexExpression))
            && _model.GetOperation(node) is IImplicitIndexerReferenceOperation implicitIndexer)
        {
            AddImplicit(implicitIndexer.LengthSymbol, EdgeKinds.Accesses, node);
            AddImplicit(implicitIndexer.IndexerSymbol, implicitIndexer.IndexerSymbol is IMethodSymbol ? EdgeKinds.Calls : EdgeKinds.Accesses, node);
            return;
        }

        if (GetSymbol(node) is IPropertySymbol { IsIndexer: true } indexer) AddMemberEdge(indexer, EdgeKinds.Accesses);
    }

    public override void VisitForEachStatement(ForEachStatementSyntax node)
    {
        AddForEach(node);
        base.VisitForEachStatement(node);
    }

    public override void VisitForEachVariableStatement(ForEachVariableStatementSyntax node)
    {
        AddForEach(node);
        if (!_inNameof) AddDeconstruction(_model.GetDeconstructionInfo(node), node);
        base.VisitForEachVariableStatement(node);
    }

    /// <summary>foreach calls GetEnumerator (an extension one too), MoveNext and Current; await foreach their async versions.</summary>
    private void AddForEach(CommonForEachStatementSyntax node)
    {
        if (_inNameof) return;
        var info = _model.GetForEachStatementInfo(node);
        AddImplicit(info.GetEnumeratorMethod, EdgeKinds.Calls, node);
        AddImplicit(info.MoveNextMethod, EdgeKinds.Calls, node);
        AddImplicit(info.CurrentProperty, EdgeKinds.Accesses, node);
    }

    private void AddDeconstruction(DeconstructionInfo info, SyntaxNode at)
    {
        AddImplicit(info.Method, EdgeKinds.Calls, at);
        foreach (var nested in info.Nested) AddDeconstruction(nested, at);
    }

    public override void VisitAssignmentExpression(AssignmentExpressionSyntax node)
    {
        if (!_inNameof)
        {
            if (!node.IsKind(SyntaxKind.SimpleAssignmentExpression)) AddOperator(node); // a += b
            else if (node.Left is TupleExpressionSyntax or DeclarationExpressionSyntax) AddDeconstruction(_model.GetDeconstructionInfo(node), node);
            else AddConversion(node.Right);
        }

        base.VisitAssignmentExpression(node);
    }

    // `is (1, var n)`: Deconstruct.
    public override void VisitRecursivePattern(RecursivePatternSyntax node)
    {
        if (node.PositionalPatternClause != null && !_inNameof && _model.GetOperation(node) is IRecursivePatternOperation pattern)
        {
            AddImplicit(pattern.DeconstructSymbol as IMethodSymbol, EdgeKinds.Calls, node);
        }

        base.VisitRecursivePattern(node);
    }

    // new Bag { 1, 2 }: Add for every element.
    public override void VisitInitializerExpression(InitializerExpressionSyntax node)
    {
        if (node.IsKind(SyntaxKind.CollectionInitializerExpression) && !_inNameof)
        {
            foreach (var element in node.Expressions) AddImplicit(_model.GetCollectionInitializerSymbolInfo(element).Symbol, EdgeKinds.Calls, element);
        }

        base.VisitInitializerExpression(node);
    }

    public override void VisitAwaitExpression(AwaitExpressionSyntax node)
    {
        if (!_inNameof)
        {
            var info = _model.GetAwaitExpressionInfo(node);
            AddImplicit(info.GetAwaiterMethod, EdgeKinds.Calls, node);
            AddImplicit(info.IsCompletedProperty, EdgeKinds.Accesses, node);
            AddImplicit(info.GetResultMethod, EdgeKinds.Calls, node);
        }

        base.VisitAwaitExpression(node);
    }

    // Query syntax: from … where … select … calls Where, Select, SelectMany, Join, OrderBy, GroupBy… (and Cast for a typed from).
    public override void VisitFromClause(FromClauseSyntax node)
    {
        AddQueryClause(node);
        base.VisitFromClause(node);
    }

    public override void VisitLetClause(LetClauseSyntax node)
    {
        AddQueryClause(node);
        base.VisitLetClause(node);
    }

    public override void VisitJoinClause(JoinClauseSyntax node)
    {
        AddQueryClause(node);
        base.VisitJoinClause(node);
    }

    public override void VisitWhereClause(WhereClauseSyntax node)
    {
        AddQueryClause(node);
        base.VisitWhereClause(node);
    }

    public override void VisitOrdering(OrderingSyntax node)
    {
        if (!_inNameof) AddImplicit(_model.GetSymbolInfo(node).Symbol, EdgeKinds.Calls, node);
        base.VisitOrdering(node);
    }

    public override void VisitSelectClause(SelectClauseSyntax node)
    {
        if (!_inNameof) AddImplicit(_model.GetSymbolInfo(node).Symbol, EdgeKinds.Calls, node);
        base.VisitSelectClause(node);
    }

    public override void VisitGroupClause(GroupClauseSyntax node)
    {
        if (!_inNameof) AddImplicit(_model.GetSymbolInfo(node).Symbol, EdgeKinds.Calls, node);
        base.VisitGroupClause(node);
    }

    private void AddQueryClause(QueryClauseSyntax node)
    {
        if (_inNameof) return;
        var info = _model.GetQueryClauseInfo(node);
        AddImplicit(info.CastInfo.Symbol, EdgeKinds.Calls, node);
        AddImplicit(info.OperationInfo.Symbol, EdgeKinds.Calls, node);
    }

    // User-defined operators and conversions: a + b, -a, a++, a += b, (decimal)money, and `Money m = 5m`.
    public override void VisitBinaryExpression(BinaryExpressionSyntax node)
    {
        AddOperator(node);
        base.VisitBinaryExpression(node);
    }

    public override void VisitPrefixUnaryExpression(PrefixUnaryExpressionSyntax node)
    {
        AddOperator(node);
        base.VisitPrefixUnaryExpression(node);
    }

    public override void VisitPostfixUnaryExpression(PostfixUnaryExpressionSyntax node)
    {
        AddOperator(node);
        base.VisitPostfixUnaryExpression(node);
    }

    public override void VisitCastExpression(CastExpressionSyntax node)
    {
        AddOperator(node);
        base.VisitCastExpression(node);
    }

    public override void VisitArgument(ArgumentSyntax node)
    {
        AddConversion(node.Expression);
        base.VisitArgument(node);
    }

    public override void VisitReturnStatement(ReturnStatementSyntax node)
    {
        AddConversion(node.Expression);
        base.VisitReturnStatement(node);
    }

    public override void VisitYieldStatement(YieldStatementSyntax node)
    {
        AddConversion(node.Expression);
        base.VisitYieldStatement(node);
    }

    public override void VisitArrowExpressionClause(ArrowExpressionClauseSyntax node)
    {
        AddConversion(node.Expression);
        base.VisitArrowExpressionClause(node);
    }

    private void AddOperator(ExpressionSyntax node)
    {
        if (_inNameof) return;
        if (_model.GetSymbolInfo(node).Symbol is IMethodSymbol { MethodKind: MethodKind.UserDefinedOperator or MethodKind.Conversion } method)
        {
            AddImplicit(method, EdgeKinds.Calls, node);
        }
    }

    /// <summary>An expression the compiler converts to another type with a user-defined implicit operator.</summary>
    private void AddConversion(ExpressionSyntax? expression)
    {
        if (expression == null || _inNameof || expression is AnonymousFunctionExpressionSyntax) return;
        var conversion = _model.GetConversion(expression);
        if (conversion.IsUserDefined) AddImplicit(conversion.MethodSymbol, EdgeKinds.Calls, expression);
    }

    /// <summary>
    /// A member the language calls without its name being written. Only members of the analyzed code count (an
    /// external one is noise, also with --external), and none the compiler declares itself (a record's
    /// Deconstruct or ==): those have no node. Only calls carry a line, as for written calls.
    /// </summary>
    private void AddImplicit(ISymbol? member, string kind, SyntaxNode at)
    {
        if (member == null || member.IsImplicitlyDeclared || !_builder.IsInternal(member)) return;
        AddMemberEdge(member, kind, kind == EdgeKinds.Calls ? at : null);
    }

    public override void VisitCatchDeclaration(CatchDeclarationSyntax node)
    {
        AddTypeEdge(_model.GetTypeInfo(node.Type).Type, EdgeKinds.Catches);
        base.VisitCatchDeclaration(node);
    }

    public override void VisitAttribute(AttributeSyntax node)
    {
        var attributeType = (GetSymbol(node) as IMethodSymbol)?.ContainingType ?? _model.GetTypeInfo(node).Type;
        AddTypeEdge(attributeType, EdgeKinds.DecoratedWith);
        if (node.ArgumentList == null) return;
        var previous = Context;
        Context = EdgeKinds.Uses;
        try { Visit(node.ArgumentList); }
        finally { Context = previous; }
    }

    // Lambdas and local functions inside a body still belong to the enclosing member: keep walking with "uses".
    public override void VisitParenthesizedLambdaExpression(ParenthesizedLambdaExpressionSyntax node) => WithContext(EdgeKinds.Uses, () => base.VisitParenthesizedLambdaExpression(node));
    public override void VisitSimpleLambdaExpression(SimpleLambdaExpressionSyntax node) => WithContext(EdgeKinds.Uses, () => base.VisitSimpleLambdaExpression(node));
    public override void VisitEqualsValueClause(EqualsValueClauseSyntax node)
    {
        AddConversion(node.Value);
        WithContext(EdgeKinds.Uses, () => base.VisitEqualsValueClause(node));
    }

    private void WithContext(string context, Action action)
    {
        var previous = Context;
        Context = context;
        try { action(); }
        finally { Context = previous; }
    }

    // ------------------------------------------------------------------ helpers

    private ISymbol? GetSymbol(SyntaxNode node) => Choose(_model.GetSymbolInfo(node), node);

    /// <summary>
    /// The symbol a name stands for. When the compiler could not decide (overload resolution failed, often because a
    /// type in the arguments is unresolved), only the overloads that can take the call's arguments count (their number,
    /// and the parameters of each lambda): the first of them, or nothing when none fits – an overload that cannot take
    /// the arguments is never the one called.
    /// </summary>
    internal static ISymbol? Choose(SymbolInfo info, SyntaxNode node)
    {
        if (info.Symbol != null) return info.Symbol;
        var candidates = info.CandidateSymbols;
        if (candidates.Length <= 1) return candidates.FirstOrDefault();
        if (!candidates.All(c => c is IMethodSymbol) || ArgumentsOf(node) is not { } arguments) return candidates[0];
        return candidates.Cast<IMethodSymbol>().FirstOrDefault(m => Accepts(m, arguments));
    }

    /// <summary>Whether a method takes this many arguments, and each lambda argument goes to a delegate with as many parameters.</summary>
    private static bool Accepts(IMethodSymbol method, IReadOnlyList<ArgumentSyntax> arguments)
    {
        var parameters = method.Parameters;
        var required = parameters.Count(p => !p.IsOptional && !p.IsParams);
        if (arguments.Count < required || (arguments.Count > parameters.Length && !parameters.Any(p => p.IsParams))) return false;
        for (var i = 0; i < arguments.Count && i < parameters.Length; i++)
        {
            if (arguments[i].NameColon != null) break; // named arguments: positions no longer line up
            var lambdaParameters = arguments[i].Expression switch
            {
                SimpleLambdaExpressionSyntax => 1,
                ParenthesizedLambdaExpressionSyntax lambda => lambda.ParameterList.Parameters.Count,
                _ => -1,
            };
            if (lambdaParameters >= 0 && DelegateArity(parameters[i].Type) is { } arity && arity != lambdaParameters) return false;
        }

        return true;
    }

    /// <summary>How many parameters a delegate type takes; Action&lt;…&gt; and Func&lt;…&gt; are counted by name when they do not resolve.</summary>
    private static int? DelegateArity(ITypeSymbol type) => type switch
    {
        INamedTypeSymbol { DelegateInvokeMethod: { } invoke } => invoke.Parameters.Length,
        INamedTypeSymbol { Name: "Action" } named => named.TypeArguments.Length,
        INamedTypeSymbol { Name: "Func", TypeArguments.Length: > 0 } named => named.TypeArguments.Length - 1,
        _ => null,
    };

    /// <summary>The arguments of the call or creation a name belongs to; null if it belongs to none.</summary>
    private static IReadOnlyList<ArgumentSyntax>? ArgumentsOf(SyntaxNode node)
    {
        var expression = node.Parent is MemberAccessExpressionSyntax access && access.Name == node ? access : node;
        return expression.Parent switch
        {
            InvocationExpressionSyntax invocation when invocation.Expression == expression => invocation.ArgumentList.Arguments,
            _ => node switch
            {
                InvocationExpressionSyntax invocation => invocation.ArgumentList.Arguments,
                BaseObjectCreationExpressionSyntax creation => (IReadOnlyList<ArgumentSyntax>?)creation.ArgumentList?.Arguments ?? Array.Empty<ArgumentSyntax>(),
                _ => null,
            },
        };
    }

    /// <summary>True when the name is the type of a <c>new</c>, an attribute or a catch clause – those are recorded elsewhere.</summary>
    private static bool IsSpecialTypePosition(SimpleNameSyntax node)
    {
        SyntaxNode current = node;
        while (current.Parent is QualifiedNameSyntax q && q.Right == current || current.Parent is AliasQualifiedNameSyntax a && a.Name == current)
        {
            current = current.Parent;
        }

        if (current.Parent is NullableTypeSyntax) current = current.Parent;

        return current.Parent switch
        {
            ObjectCreationExpressionSyntax creation => creation.Type == current,
            AttributeSyntax attribute => attribute.Name == current,
            CatchDeclarationSyntax catchDeclaration => catchDeclaration.Type == current,
            _ => false,
        };
    }

    /// <summary>True for the right side of <c>A.B</c> (a member access or a qualified name).</summary>
    private static bool IsQualified(SimpleNameSyntax node) => node.Parent switch
    {
        MemberAccessExpressionSyntax access => access.Name == node,
        QualifiedNameSyntax qualified => qualified.Right == node,
        _ => false,
    };

    /// <summary>The type an alias stands for, as if written out: <c>List&lt;Foo&gt;</c> reaches Foo, <c>(A, B)</c> A and B.</summary>
    /// <param name="head">False where the alias names the type of a <c>new</c>, an attribute or a catch: only its arguments count.</param>
    private void AddAliased(ITypeSymbol type, string context, bool head)
    {
        switch (type)
        {
            case IArrayTypeSymbol array:
                AddAliased(array.ElementType, context, head);
                return;
            case IPointerTypeSymbol pointer:
                AddAliased(pointer.PointedAtType, context, head);
                return;
            case INamedTypeSymbol { IsTupleType: true } tuple:
                foreach (var element in tuple.TupleElements) AddAliased(element.Type, context, head: true);
                return;
            case INamedTypeSymbol { OriginalDefinition.SpecialType: SpecialType.System_Nullable_T } nullable:
                AddAliased(nullable.TypeArguments[0], context, head);
                return;
            case INamedTypeSymbol named:
                if (head) AddTypeEdge(named, context);
                // As for a generic name written out: the arguments of an injected type are merely used.
                var argumentContext = context == EdgeKinds.Injects ? EdgeKinds.Uses : context;
                foreach (var argument in named.TypeArguments) AddAliased(argument, argumentContext, head: true);
                return;
        }
    }

    private static bool IsSubscription(SimpleNameSyntax node)
    {
        SyntaxNode current = node;
        if (current.Parent is MemberAccessExpressionSyntax access && access.Name == current) current = access;
        return current.Parent is AssignmentExpressionSyntax assignment
               && assignment.Left == current
               && assignment.Kind() is SyntaxKind.AddAssignmentExpression or SyntaxKind.SubtractAssignmentExpression;
    }

    /// <param name="at">Where the reference occurs; given for calls and instantiations so the call order is known.</param>
    private void AddTypeEdge(ITypeSymbol? type, string kind, SyntaxNode? at = null)
    {
        var named = GraphBuilder.UnwrapType(type);
        if (named == null) return;
        if (IsSelf(named) && kind is not (EdgeKinds.Inherits or EdgeKinds.Implements)) return;
        _builder.AddEdge(_source, _builder.TypeKey(named), kind, LineOf(at));
    }

    private void AddMemberEdge(ISymbol member, string kind, SyntaxNode? at = null)
    {
        _builder.AddEdge(_source, _builder.MemberKey(member), kind, LineOf(at));
    }

    private int LineOf(SyntaxNode? node) => node == null || WithoutLines ? 0 : node.GetLocation().GetLineSpan().StartLinePosition.Line + 1;

    private bool IsSelf(INamedTypeSymbol type)
    {
        for (var t = _selfType; t != null; t = t.ContainingType)
        {
            if (SymbolEqualityComparer.Default.Equals(t.OriginalDefinition, type)) return true;
        }

        return false;
    }
}
