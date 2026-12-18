# What CodeMap reads and computes

The short version is in the [README](../README.md). This page has the details: what each language maps to, the
relationships, metrics and findings, and how the analysis works.

## Languages

### C#

Built in, with Roslyn.

* **What you can open:** a solution (`.sln`, `.slnx`, `.slnf`), a project (`.csproj`), a `.cs` file or a folder.
* **Projects:** .NET Framework, .NET Standard and .NET (Core, 5 and newer). They are read the way MSBuild reads them
  (imports, `Directory.Build.props` / `.targets`, central package versions), without building.
* **Recognised:**
  * ASP.NET Core controllers, Razor Pages, Blazor components, SignalR hubs and middleware;
  * dependency injection with `Microsoft.Extensions.DependencyInjection`, including keyed services, factories,
    typed `HttpClient`s and Aspire's `Add…DbContext`;
  * EF Core `DbContext`s, hosted services, and MediatR and message handlers;
  * test projects: xUnit, NUnit, MSTest and TUnit.

Projects **don't need to be built**. CodeMap reads `.csproj` files directly and takes framework types from the
installed .NET. If `dotnet restore` has run, types from NuGet packages are recognised too (through
`obj/project.assets.json`).

The ready-made program has .NET built in. If the .NET SDK is installed, `codemap` still finds it and uses its libraries
(the newest version) to resolve framework types. `codemap --version` shows where it takes them from.

### TypeScript and JavaScript

A plugin (`analyzers/typescript`, included in the releases) that needs **Node.js 18+**. The VS Code extension runs it on
the Node.js built into VS Code.

* **Files:** `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` (CommonJS too). Not read: declaration files
  (`.d.ts`), minified bundles, generated files unless asked for, and Qt translation files (XML in a file named `.ts`,
  as C++ projects keep them).
* **What you can open:** a folder, a `package.json`, a `tsconfig.json` / `jsconfig.json`, or a single file.
* **Monorepos:** npm, pnpm and yarn workspaces and tsconfig `paths`, without `npm install`.
* **tsconfig:** the package's `tsconfig.json` / `jsconfig.json` (or the nearest one above), with `extends` followed. A
  config that hands its files on through `references` (what create-vite and create-vue generate: `tsconfig.json` →
  `tsconfig.app.json`, `tsconfig.node.json`) is followed too: each file gets the `paths` of the config that lists
  it, and `strict` and `jsx` come from there when `tsconfig.json` has no options of its own. An import through an
  alias no config declares (one only the bundler knows) makes no edge; a warning names such imports.

The unit of the map is the **file**: packages (`package.json`) → folders → files → declarations (classes, interfaces,
functions, types, constants) and class members.

* **Edges:**
  * `imports` between files;
  * calls (in order, also through `index.ts` barrel files and through interfaces);
  * `new` and JSX;
  * inheritance and implementations;
  * types in signatures and annotations (also the constraints and defaults of type parameters);
  * decorators (also of parameters);
  * CommonJS `require()`;
  * npm packages and dependencies between monorepo packages (workspaces).
* **Top-level code** (`module.exports = {…}`, assignments, `export default {…}`) is a member of its own, so what it uses
  is not "unused".
* **Single-file components** (`.vue`, `.svelte`, `.astro`) are files on the map with the imports of their scripts.
  Imports of a component are edges like imports of code: relative ones and those through a `paths` alias or
  `baseUrl` (`import HomeView from '@/views/HomeView.vue'`).
* **Entry points** come from:
  * `package.json` (`main`, `module`, `bin`, `exports`, also when built to `build/<format>/`);
  * files that run code;
  * file-based routing (Next.js, SvelteKit, SolidStart, Astro, Nuxt). SvelteKit's `$lib` is `src/lib`.
* **Workspaces** (`pnpm-workspace.yaml`, `workspaces`): a package the workspace excludes gets its dependencies on
  workspace names from npm.

Frameworks recognised from the imports:

* **Express:**
  * every `app.get('/orders/:id', …)` / `router.post(…)` / `router.route(…).put(…)` is its own route node
    (`GET /orders/:id`);
  * the prefix comes from `app.use('/catalog', router)`, also through chains such as
    `Router().use('/api', Router().use(articles))`;
  * the code of inline handlers belongs to the route; named handlers and middleware are called by it;
  * the Flow view starts from the routes.
* **NestJS:**
  * entry points: controllers (routes with their full path, including `app.setGlobalPrefix(…)`), providers, guards,
    interceptors, modules, GraphQL resolvers, gateways, `@Cron` / `@MessagePattern`…;
  * the DI view shows Nest's container: module providers (`useClass`, `useValue`, `useFactory`, `useExisting`,
    tokens), `Scope.REQUEST` / `TRANSIENT` scopes, `@Inject`, `@InjectRepository`, `@Optional`;
  * CodeMap shows where the request scope "spreads" to dependent services (a note, not an error), and where an
    interface is injected without a token.
* **Angular:**
  * components, directives, pipes, modules and services;
  * `providedIn: 'root'`, module and component providers;
  * standalone applications (`bootstrapApplication(App, { providers })`, `ApplicationConfig`,
    `provideX(new T())`), `inject()`;
  * an error when a root service needs something only components provide.

```bash
codemap path/to/app                 # a folder with package.json / tsconfig.json
codemap path/to/repo                # C# and TypeScript in one repo: one map of both languages
codemap path/to/repo --lang csharp  # one language only
codemap --version                   # which languages are available (and whether Node.js is there)
```

### Python

A plugin (`analyzers/python`, included in the releases) that runs on **Python 3.9+** and its standard library alone:
nothing to install, no virtual environment needed. It finds `python3`, `python` or `py -3` on the `PATH`, or the one
`CODEMAP_PYTHON` names; the VS Code extension uses the interpreter the Python extension chose for the workspace.

* **What you can open:** a folder, a `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt`, or a `.py` file.
* **Projects:** `pyproject.toml` (PEP 621, Poetry, PDM, Hatch, setuptools, uv workspaces), `setup.cfg`, `setup.py`
  (read, not run), `Pipfile` and requirements files. A folder of scripts without any of them is a project too.
* **Layouts:** `src/` layouts, `package-dir`, namespace packages, several projects in one repository (a project's
  imports of another are `projectReference`s), a folder inside a project (with the project's ids).
* **Left out:** virtual environments (recognised by `pyvenv.cfg`, whatever they are called), `__pycache__`, build
  output, `*.egg-info`; generated code (`*_pb2.py`, Django and Alembic migrations) unless asked for.
* **Newer syntax** than the Python running the analysis is a module with a warning, except Python 3.14's
  `except A, B:`, which older Pythons read once it is spelled `except (A, B):`.

The unit of the map is the **module** (a `.py` file): projects → packages → modules → declarations (classes,
Protocols as interfaces, enums, functions, module variables) and class members (methods, `__init__` as the
constructor, properties, fields from the class body and from `self.x = …`).

* **Resolution:** Python has no compiler to ask, so the plugin follows the language's own rules: imports (relative,
  `*` with `__all__`, `TYPE_CHECKING`), re-exports through `__init__.py` to the real declaration, the method resolution
  order and `super()`, and the type of a receiver from what the code says: annotations (`Optional`, `X | None`,
  `list[X]`, strings, `Self`), constructor calls, return values, `self` and `cls`, fields set in `__init__`, loops and
  `with`. A call whose receiver cannot be typed makes no edge rather than a guessed one.
* **Edges:** `imports` between modules, calls (in order), class calls (`instantiates`), inheritance, implemented
  Protocols and abstract methods, overrides, constructor parameters (`injects`), annotations (`accepts`, `returns`,
  `holds`), fields and properties (`accesses`), `raise` and `except`, decorators, PyPI packages.
* **Entry points:** `if __name__ == "__main__":`, `__main__.py`, `#!` scripts, `[project.scripts]` / console scripts,
  modules nothing imports whose top-level code calls something (scripts, examples), and what configuration modules
  (`settings.py`, `celeryconfig.py`, `docs/conf.py`…) name by dotted path.
* **Tests:** `test_*.py`, `*_test.py`, `conftest.py`, `tests/`, and a folder pytest's `testpaths` names when it is a
  folder of tests: most of its files have a test file name (the project's `python_files` count). Celery's `t/unit` is
  test code as a whole, helpers included; `testpaths = sklearn`, which names the package for its doctests, leaves
  the package code.
* **Unused code:** private names nothing references. A private member is not reported when code without types may
  use it (its name is used on an object of unknown type or in `getattr`, or it is a method of a class derived from a
  third-party class, which may call it as a hook); it is tagged `maybe-used`.

Frameworks recognised from what the code imports and calls:

* **FastAPI:** routes with their full paths (`APIRouter(prefix=…)`, `include_router(…, prefix=…)`), and `Depends` in
  the DI view: per request, `use_cache=False` per call, `@lru_cache` providers for the whole application, aliases of
  `Annotated[T, Depends(…)]`, `dependencies=[…]`. A cached provider that takes a per-request one is an error.
* **Flask:** routes on apps and blueprints with their prefixes, `add_url_rule` and `MethodView`, request hooks and
  error handlers, the `create_app` factory.
* **Django and Django REST framework:** URLconfs with `include()` and routers (full paths), function and class-based
  views, viewsets and their actions, models and their relations, what Django loads itself (admin, apps, commands,
  template tags, signal receivers, middleware named in the settings).
* **Background work and command lines:** Celery, Dramatiq and RQ tasks (`task.delay(…)` is a call of the task), click
  and typer commands.
* **Data:** SQLAlchemy (also Flask-SQLAlchemy, SQLModel) and Django models as entities with their relations; `Order.objects`
  and `session.query(Order)` results typed as their model; Pydantic models as DTOs and settings as options.
* **Tests:** pytest fixtures by parameter name through `conftest.py`, `TestCase` classes anywhere.

```bash
codemap path/to/project             # a folder with pyproject.toml / requirements.txt, or of scripts
codemap path/to/repo --lang python  # only the Python of a repository
CODEMAP_PYTHON=/path/to/python codemap path/to/project
```

### C and C++

A plugin (`analyzers/cpp`, included in the releases) that runs on **Node.js 18+** with tree-sitter and its C and C++
grammars as WebAssembly: nothing to install, build or configure, the same build on every platform; the VS Code
extension uses the editor's own Node.js. tree-sitter reads the code as written, so a project maps without its
compiler, its dependencies or a configured build (no `compile_commands.json` needed, though one is used when found).

* **What you can open:** a folder, a `CMakeLists.txt`, a Visual Studio `.sln` / `.slnx` (one with C++ projects only; a
  solution with C# projects maps its C#, and its folder maps both) or `.vcxproj`, an Unreal `.uproject`, or a source
  or header. A solution kept apart from its code (`contrib/vs/zlib.sln` naming `..\..\src\*.c`) maps nothing by
  itself: the warning names the folder to open instead.
* **Projects:**
  * CMake targets (`add_library`, `add_executable`, Qt's `qt_add_executable`), read, not run: `add_subdirectory`,
    variables, `file(GLOB)`, `target_sources`, include directories and links between targets (`projectReference`);
    other libraries (`Qt6::Widgets`, `fmt::fmt`) are external. A `foreach` over items that are written out is read
    for each of them, and the project's own functions and macros are read where they are called (googletest's
    `cxx_library(gtest …)`); a target whose name cannot be told this way is left out. A target linking a test framework, or registered with
    `add_test` / `gtest_discover_tests`, is a test project;
  * Visual Studio projects (`.vcxproj`: their files, references and include directories);
  * Unreal Engine modules (the folder of `Name.Build.cs`, with the modules it depends on); its `.Build.cs` and
    `.Target.cs` files are not taken for C# code;
  * a project per folder with another build file (Makefile, meson, Bazel, autotools, vcpkg, Conan), and the folder's
    name for code outside any.
* **Left out:** build trees (`build`, `cmake-build-*`, any folder with a `CMakeCache.txt`), Unreal's `Intermediate` and
  `Binaries`, vendored code (`third_party`, `3rdparty`, `external`, `vendor`, `deps`…), generated files (`moc_*`, `ui_*.h`,
  `*.generated.h`, `*.pb.cc`…) unless asked for.
* **C or C++:** `.c` files are C, `.cpp` / `.cc` / `.cxx` C++; a `.h` is read as what includes it.

The map is shaped like C#'s: projects → **namespaces** → types (classes, structs and unions, enums; a class of pure
virtual functions and no data is an interface) → members. Code outside any namespace (all of C, much C++) is grouped
by folder (`include/` and `src/` left out, so a header and its source land together), and free functions, globals and
aliases sit in a holder per header and source pair (`orders.h` + `orders.cpp`).

* **A declaration and its definition are one node:** a method declared in a header and defined in a `.cpp` has the
  definition as its place and the declaration as an extra one; a class keeps its `.cpp` files as extra places (so git
  history counts them), and the file-local helpers of a class's source (`static` or anonymous-namespace functions)
  are its private static members. What several source files each define for themselves, with no header declaring it,
  stays apart: two programs in one folder keep their own `main`, functions and types.
* **Before parsing:** one branch of each `#if` is read (reading all of them unbalances the braces; a switch that turns
  a feature off, `#ifdef SQLITE_OMIT_…`, is taken as not set), and macros that only decorate declarations are left
  out: export macros (`class SHOP_API Order`), the project's own `#define`s that stand for nothing, a keyword or an
  attribute (`SQLITE_PRIVATE`, `GUARDED_BY(mu)`). The project's macros that stand for a namespace
  (`FMT_BEGIN_NAMESPACE`, `SPDLOG_NAMESPACE`), a template header, `try` or `catch` are expanded. Files that are still
  mostly unreadable are named in a warning.
* **Resolution:** the types of expressions come from what the code declares: locals, parameters, fields and globals
  (through `const`, references, pointers and smart pointers), `auto` from its initializer, a call from its callee's
  return type, a range-for variable from its container. Names are looked up as C++ does (the class and its bases,
  the enclosing namespaces, `using`), overloads told apart by argument count, then literal argument types. A call that
  cannot be told (a template parameter's member, a macro) makes no edge rather than a guessed one.
* **Edges:** calls (in order), `new`, `make_unique` and objects made on the stack (`instantiates`), inheritance and
  implemented interfaces, overrides of virtual functions (a call of a pure virtual reaches its implementations in call
  flows), constructor parameters (`injects`), signature and field types through smart pointers and containers
  (`accepts`, `returns`, `holds`), fields and globals (`accesses`), `throw` and `catch`, functions named as values (C
  callback tables), and the libraries projects link.
* **Entry points:** `main` (and `WinMain`, `DllMain`, `LLVMFuzzerTestOneInput`…), executable targets.
* **Tests:** GoogleTest (`TEST`, `TEST_F`: the test runs as its fixture), Catch2 and doctest (`TEST_CASE`, `SCENARIO`),
  Boost.Test, Qt Test (`QTEST_MAIN`), files in `test/` / `tests/` or named `*_test.cpp`, and the files of test targets.
* **Unused code:** private members and file-local functions and types nothing references (virtual functions,
  operators, destructors, constructors and annotated members are left alone). A private member whose name is called
  or read on something whose type is not known (template code), or that a macro names, is tagged `maybe-used`
  rather than reported.

Frameworks recognised from the code itself:

* **Qt:** signals and slots (`slots` are handlers, `emit` a call), `connect` with member pointers or `SIGNAL()` /
  `SLOT()` (the connecting code subscribes to the signal; a signal does not make its class depend on its receivers),
  `Q_PROPERTY` with its READ / WRITE / NOTIFY members, `Q_INVOKABLE` members (called from QML), widgets as components.
* **Unreal Engine:** `UCLASS` / `USTRUCT` / `UPROPERTY` / `UFUNCTION` as attributes; functions Blueprints or the network
  call (`BlueprintCallable`, `BlueprintNativeEvent`, `Server`, `Client`…) and game modes as entry points; the body of
  `Name_Implementation` as `Name`'s; `UINTERFACE`'s I-class as an interface; console variables and commands
  (`TAutoConsoleVariable`) as entry points.

```bash
codemap path/to/project            # a folder with CMakeLists.txt, a .sln / .vcxproj, a .uproject, or sources
codemap path/to/repo --lang cpp    # only the C and C++ of a repository
CODEMAP_CPP_STATS=1 codemap path/to/project   # how many calls were resolved, and how much the parser could not read
CODEMAP_CPP_UNRESOLVED=calls.json codemap path/to/project   # the calls to the code's own names left unresolved
```

### Swift

A plugin (`analyzers/swift`, included in the releases) that runs on **Node.js 18+** with tree-sitter and its Swift
grammar as WebAssembly, like C and C++: no Xcode, Swift toolchain, resolved packages or build needed, so an iOS app maps
on Linux or Windows too. The project files are read, never run.

* **What you can open:** a folder, a `Package.swift`, an `.xcodeproj` or `.xcworkspace` (a folder that CodeMap takes as
  one project file), a Tuist `Project.swift`, an XcodeGen `project.yml`, a `Podfile`, a `.podspec` or a `.swift` file.
* **Projects** (targets):
  * Swift Package Manager: `Package.swift` read with the Swift grammar: `.target`, `.executableTarget`, `.testTarget`
    and `.macro`, with their `path`, `sources` and `exclude` or the default `Sources/<name>` and `Tests/<name>`.
    Dependencies on other targets are `projectReference`s; a product of a package that is on the map links its
    targets, any other is an external package. `let` arrays written out in the manifest are followed;
  * Xcode: the native targets of `project.pbxproj` with the files of their build phase, Xcode 16's synchronized
    folders (less their exceptions), target dependencies and Swift package products (as above: a local package's
    product links its targets). A workspace maps the projects and package folders it lists. Several targets of the
    same files (one per platform) are one project;
  * Tuist (`Project.swift`) and XcodeGen (`project.yml`): their targets, sources, excludes and dependencies;
  * CocoaPods: the pods of a `Podfile` are external packages of the target they are listed under, and a `.podspec`'s
    `source_files` (and its test spec's) are a project when nothing above holds those files;
  * a folder project for the files no target holds.
  A folder with both a `Package.swift` and an `.xcodeproj` of the same files (Alamofire) is mapped by the package; open
  the `.xcodeproj` itself to map its targets.
* **Left out:** `.build`, `DerivedData`, `Pods`, `Carthage`, `SourcePackages`, `xcuserdata`, documentation catalogs'
  tutorial code (`*.docc`); the manifests themselves
  (`Package.swift`, `Project.swift`, Tuist's helpers); generated files (`*.generated.swift`, R.swift, SwiftGen and
  Sourcery outputs, files marked `@generated` or "DO NOT EDIT").

The map: targets → **folders** within the target (`swift:ns:Shop/Orders`; `Shop/` for the files at its top) → types
(`class`, `actor` as a class with the modifier `actor`, `struct`, `enum` with its cases counted, `protocol` as
`interface`) → members (`func` a method, `init` a constructor, computed properties and `subscript` properties, stored
`let` / `var` fields, `typealias` and `associatedtype` aliases). Nested types sit in their outer type.

* **Extensions join their type:** an extension of a type of the map adds its members and conformances to that type, and
  its file is an extra place of the type (as C#'s `partial`). An extension of a type from outside (`extension String`,
  `extension View`) is a node of kind `extension`, one per target and folder; one of a type of another target of the
  map `extends` it.
* **Free functions, globals, top-level code** (`main.swift`) and `#Preview` blocks sit in a `module` node per file.
* **Ids** use Swift's names with the argument labels: `swift:Shop:Order.addLine(_:quantity:)`, with the parameter types
  only when two overloads share their labels (`add(_:Line)`), and `#static` for a static member that shares an instance
  member's name. Access: `open` / `public` are public, `package` / `internal` internal, `fileprivate` / `private`
  private (`open`, `package` and `fileprivate` also stay as modifiers); attributes (`@MainActor`, property wrappers,
  macros) are attributes.
* **Resolution:** the types of expressions come from what the code declares: parameters, properties, locals with a
  type or an initializer (`Order(…)`, `.init(…)`, a call's return type), `self` and implicit `self`, static members,
  `if let` / `guard let`, optional chaining, `as?` / `as!`, `for` over arrays and dictionaries, closures' parameters
  (also from the type of the parameter they are passed to), `try` and `await`. Leading-dot members (`.paid`,
  `.init(…)`) are looked up in the type the context expects. A call is told apart from its overloads by its argument
  labels (defaults, variadics and trailing closures counted), then by the number of arguments, then by their types; a
  method found on a type and its bases is the most derived one. A target sees the targets it depends on, and theirs. A
  call that cannot be told makes no edge rather than a guessed one.
* **Edges:** calls, initializers (`instantiates`), class inheritance, protocol conformance (`implements`, also from an
  extension, and a member to the requirement it satisfies), `override`, signature and stored property types through
  optionals, arrays, dictionaries, `some` and `any` (`accepts`, `returns`, `holds`), `init` parameters (`injects`),
  properties and globals (`accesses`), `throw` and `catch … as`, and generic constraints, casts and metatypes (`uses`).
  Call flows dispatch a call of a protocol requirement to the types that conform.
* **Entry points:** `@main` types (with their `main()`), `main.swift`, executable targets and apps.
* **Tests:** XCTest (`XCTestCase` subclasses: `test…` methods and `setUp` / `tearDown`), Swift Testing (`@Test`,
  `@Suite`), test targets, files in `Tests/` (`UnitTests/`, `UITests/`, `IntegrationTests/`…) or named `*Tests.swift` /
  `*Spec.swift`.
* **Unused code:** private and fileprivate members and types nothing references. Overrides, initializers, `deinit`,
  protocol requirements and members of tests are left alone. Tagged `maybe-used` rather than reported: members reached
  by the Objective-C runtime or Interface Builder (`@objc`, `@IBOutlet`, `@NSManaged`…), and private members whose name
  is called on something whose type is not known.

Frameworks recognised from the code itself:

* **SwiftUI:** `View` conformers are components, an `App` an entry point, `@Environment` / `@EnvironmentObject` /
  `@ObservedObject` / `@Bindable` properties are what a view needs (`injects`, so they show in the DI view), and
  `#Preview` blocks and `PreviewProvider`s use their views.
* **UIKit and AppKit:** view controllers, views and cells are components, `@IBAction` methods handlers, application
  and scene delegates entry points.
* **Vapor:** `app.get("orders", ":id") { … }`, `grouped(…)`, `group(…) { … }`, `use: handler` and
  `register(collection:)` are routes with their full path (`GET /api/orders/:id` in `doc`); a `RouteCollection`'s
  `boot(routes:)` is an entry point, `Middleware` conformers middleware, and Fluent `Model`s entities.

```bash
codemap path/to/App                     # a folder with Package.swift, an .xcodeproj, Project.swift, project.yml or sources
codemap path/to/App/App.xcodeproj       # only the targets of an Xcode project
codemap path/to/repo --lang swift       # only the Swift of a repository
CODEMAP_SWIFT_STATS=1 codemap path/to/App   # how many calls were resolved, and how much the parser could not read
CODEMAP_SWIFT_UNRESOLVED=calls.txt codemap path/to/App    # the names of calls left unresolved, the code's own first, with places
```

### Several languages, and the samples

* A repository with C#, TypeScript, Python, C++ and Swift gives one map with all of them side by side. The levels are then called
  "Projects / Packages", "Types / Files / Modules"… Maps of different languages have no edges between them yet (e.g.
  HTTP calls from TypeScript to C# controllers).
* [`samples/Shop`](../samples/Shop): a C# solution (DDD, DI, events, a deliberate cycle and dead code).
* [`samples/shop-ts`](../samples/shop-ts): the same shop in TypeScript (a NestJS API, an Express gateway, an Angular
  front end on a shared domain library), with a deliberate cycle, dead code and DI container problems.
  `codemap samples` gives one map of it and the C# solution.
* [`samples/shop-py`](../samples/shop-py): the same shop in Python (a FastAPI API, a Django back office, a Flask app and
  a Celery worker on a shared domain library), with a deliberate cycle, dead code and a captive dependency.
* [`samples/shop-cpp`](../samples/shop-cpp): the same shop in C++ (CMake targets for the domain, the application and
  the infrastructure, a command line and a Qt window, GoogleTest and Catch2 tests), beside a C library and an Unreal
  module, with a deliberate cycle and dead code.
* [`samples/shop-swift`](../samples/shop-swift): the same shop in Swift (a Swift package with the domain, the
  application, the infrastructure, a command line, a Vapor server and XCTest and Swift Testing tests, beside an iOS app
  in an Xcode project with SwiftUI and UIKit), with a deliberate cycle and dead code.
* [`samples/Booking`](../samples/Booking): an ASP.NET Core API and a TypeScript client in one folder. It is a test bed
  that contains the edge cases of C# and TypeScript mapping, each listed with what its map must show.

Other languages can be added as [plugins](plugins.md).

## Relationships: 19 kinds of edges, weighted (number of occurrences)

| Kind | C# example | What for |
|---|---|---|
| `inherits`, `implements` | `class Order : AggregateRoot, IAuditable` | hierarchies, contracts |
| `implements` (method → interface method) | `HandleAsync` → `ICommandHandler.HandleAsync` | navigating through abstractions |
| `overrides` | `override decimal DiscountFor(...)` | polymorphism |
| `calls` | `_repo.AddAsync(order)` | the method → method call graph |
| `instantiates` | `new OrderLine(...)` | who creates objects (factories, `new` in the wrong places) |
| `injects` | `public Handler(IOrderRepository repo)` / primary ctor | **the DI dependency graph**, the real architecture of the application |
| `holds` | `private readonly List<Order> _orders` | composition and aggregation |
| `accesses` | `order.Total`, `_clock.Now` | reads/writes of fields and properties (class cohesion) |
| `subscribes` | `bus.Published += OnPublished` | hidden flows through events |
| `throws`, `catches` | `throw new DomainException(..)` | exception flow |
| `returns`, `accepts` | method signatures | API contracts |
| `extends` | `static IServiceCollection AddShop(this IServiceCollection s)` | extension methods |
| `decoratedWith` | `[ApiController]`, `[Fact]` | attributes |
| `uses` | `typeof(X)`, static calls, `is X` | other dependencies |
| `projectReference`, `packageReference` | `.csproj` | architecture at the project level |
| `changesWith` | two files changed in the same commits | **hidden coupling** from git history (not a dependency in the code) |

TypeScript adds `imports` between files.

## Metrics

At every level: project → namespace → type → member.

* **Size:** LOC, number of members, methods, fields…
* **Cyclomatic complexity** of every method, and the sum per type (WMC).
* **Coupling:** `Ca` (how many types use me), `Ce` (how many types I use), **instability** `Ce/(Ca+Ce)`.
* **Abstractness** and **distance from the main sequence** (Robert C. Martin) for namespaces and projects. They show
  the "zone of pain" (concrete and heavily used) and the "zone of uselessness".
* **DIT / NOC:** depth of inheritance and number of subclasses.
* **Fan-in / fan-out** of methods.

## Insights

* **Hotspots** = complexity × change frequency from git. Code that is complicated *and* constantly changing is the
  best candidate for refactoring (Adam Tornhill's approach, "Your Code as a Crime Scene").
* **Dependency cycles** (Tarjan SCC) between types, namespaces and projects.
* **Architecture layers** computed from the code alone: every namespace and project gets a layer number (dependencies
  should point down). **Upward dependencies** are the minimal set of edges whose removal breaks all the cycles, i.e.
  the best places to cut.
* **Hidden coupling from git** (change coupling): types that keep changing together (shared commits / average number
  of changes) but have no dependency on each other in the code. Usually duplicated logic, a hidden contract (e.g. a
  JSON format, a queue name) or a client–server pair.
* **DI map:**
  * registrations from `IServiceCollection` (`AddSingleton/Scoped/Transient`, `TryAdd*`, `Keyed*`,
    `AddHostedService`, `AddDbContext`, `AddHttpClient<T>`, factories and forwardings);
  * the lifetime of every service;
  * from those, **captive dependencies** (a singleton holding a scoped or transient service) and **missing
    registrations** (a constructor needs something nobody registers).

  Controllers, hubs and middleware activated by the framework are taken into account. For TypeScript the same view
  shows the NestJS and Angular containers.
* **Dead code candidates:** non-public symbols nothing refers to.
* **Roles** recognised heuristically: controller, DbContext, repository, handler (MediatR/CQRS), hosted service,
  middleware, test, options, DTO, extensions…
* **Impact analysis** (in the viewer): what breaks if I change this type (transitive reverse dependencies), and the
  **path** between any two elements ("how does the controller reach the database?").

## Findings and the health score

33 rules read the map for problems. They are in the `.md` report and in the MCP server. Each finding comes with its
evidence: the nodes, the `file:line` places, the numbers against their thresholds, and what usually fixes it.

* **Spaghetti:**
  * cycles at every level, each with the cheapest cut;
  * tangles of 8+ types, and hubs;
  * god classes and feature envy (Lanza–Marinescu: WMC, ATFD, TCC, LAA, FDP);
  * hidden change coupling, shotgun surgery and hotspots.
* **Structure:**
  * inner layers depending on outer ones, by their names (Domain → Infrastructure);
  * stable modules depending on volatile ones (Martin's SDP);
  * the zones of pain and uselessness;
  * large types, and long or complex methods with long parameter lists;
  * deep inheritance and middle men;
  * one-type namespaces and tiny projects;
  * production code using test code;
  * interfaces nothing implements.
* **DI:** the issues above, circular wiring and constructor over-injection.
* **Dead code**, grouped by type.

Test code, generated code and EF migrations are left out. The score is
`100 − (25·cycles + 20·layers + 20·coupling + 20·findings + 15·size)`, graded A–E, and the report shows what each part
costs. `FindingsAnalysis.Compute(graph)` gives the same in code.

## Checks inside function bodies

`--checks` (on by default for `codemap mcp`). The problems are `code.*` findings with `file:line`.

* **C#:**
  * a short list of compiler warnings that hold up without restored packages: unreachable code, a task that is not
    awaited, unused variables, comparisons and assignments to the same variable, `Equals` without `GetHashCode`, and
    null dereferences when the project enables `<Nullable>`;
  * CodeMap's own rules: empty or swallowing `catch`, `throw ex;`, `throw` in `finally`, `async void`, `.Result` /
    `.Wait()` / `.GetAwaiter().GetResult()`, `lock (this)`, `==` on floating-point numbers, a property that calls
    itself, a `new` disposable that is never disposed.
* **TypeScript / JavaScript:**
  * compiler checks: impossible comparisons, a forgotten `await` in a condition, use before assignment, and null and
    unused checks when `strict` / `noUnused*` are on;
  * CodeMap's own rules: empty or swallowing `catch`, floating promises, a promise used as a condition, `forEach` with
    an `async` callback, an `async` Promise executor, unreachable code, `x = x`, `x === x`, duplicate `case`, constant
    conditions, and loose `==` between different types.
* **Python** (CodeMap's own rules, no linter needed; a line with `# noqa` is left alone):
  * exceptions: bare `except:`, an `except` of everything that is empty or drops the error, `return` / `break` /
    `continue` in `finally`, `raise NotImplemented`, an exception created without `raise`;
  * async: an `async def` called without `await` (also as a condition), blocking calls in `async def` (`time.sleep`,
    `requests`, `subprocess`, `os.system`, `urlopen`, `input`);
  * correctness: mutable default arguments, `== None`, `is` with a literal, `assert (x, "msg")`, duplicate dict keys,
    a function defined twice, f-strings without placeholders, `x = x`, `x == x`, constant conditions;
  * dead code: unreachable code, unused imports and variables; and, as information, variables named like built-ins.
* **C and C++** (CodeMap's own rules, narrowed on real code to stay quiet):
  * correctness: `if (x = y)`, `if (x);` before a block, a `case` that runs on into the next (not with
    `[[fallthrough]]`, a fallthrough macro or comment), a virtual function called in a constructor or destructor,
    returning the address of a local, `sizeof` of a pointer used as a buffer size, a `char*` compared with `==` to a
    literal, `x = x`, `x == x`, duplicate `case`, constant conditions, `==` on floating-point numbers, `gets` / `strcpy` /
    `sprintf`, `using namespace` in a header;
  * resources and concurrency: a class with virtual functions and no virtual destructor, `delete` / `delete[]` that
    does not match `new` / `new[]` (also across a constructor and destructor), a local from `new` never let go, a lock
    (`std::lock_guard<…>(m);`) that unlocks at once;
  * exceptions: an empty or swallowing `catch`, catching by value, throwing a pointer, an exception made without
    `throw`;
  * dead code: unreachable code (not across a branch of `#if` left out).
* **Swift** (CodeMap's own rules, narrowed on real code to stay quiet):
  * errors: `try!` outside tests, `try?` whose result is dropped, an empty `catch`, `fatalError("not implemented")` or
    `fatalError("TODO")` left in;
  * crashes: `as!`, an implicitly unwrapped property (`var name: String!`) that is not an `@IBOutlet`,
    `DispatchQueue.main.sync` called on the main queue;
  * memory: a closure stored in a property that captures `self` strongly (no `[weak self]` / `[unowned self]`);
  * correctness: `x = x`, `x == x`, constant conditions, `==` on floating-point numbers, unreachable code.

Test code and generated code are not checked. The checks do not change the health score, which measures structure.

## The graph (data format)

The main format is **CodeMap JSON** (`*.codemap.json`): readable for people, easy to load in any language and for
LLMs. Nodes form a containment tree (`parent`); edges describe the other relationships.

C# identifiers are the standard C# *documentation comment IDs* (`T:Shop.Domain.Orders.Order`,
`M:Shop.Domain.Orders.Order.AddLine(Shop.Domain.Catalog.Product,System.Int32)`), so they are stable between runs and
match what XML docs and Roslyn use. Other languages use their own prefix (TypeScript: `ts:<package>:<file>#<name>`).

```json
{
  "format": "codemap", "version": "1.1",
  "nodes": [
    { "id": "T:Shop.Domain.Orders.Order", "kind": "class", "name": "Order",
      "parent": "namespace:Shop.Domain/Shop.Domain.Orders", "project": "project:Shop.Domain",
      "signature": "public sealed class Order : AggregateRoot",
      "location": { "file": "src/Shop.Domain/Orders/Order.cs", "line": 8, "endLine": 69 },
      "tags": ["in-cycle", "hotspot"],
      "metrics": { "loc": 62, "complexity": 16, "ca": 13, "ce": 10, "instability": 0.435 } }
  ],
  "edges": [
    { "source": "M:Shop.Application.Orders.PlaceOrderHandler.HandleAsync(...)",
      "target": "M:Shop.Domain.Orders.Order.Place", "kind": "calls", "weight": 1 }
  ],
  "analysis": { "cycles": [...], "hotspots": [...], "layers": [...], "changeCoupling": [...], "di": {...} }
}
```

Full specification: [format.md](format.md). JSON Schema: [codemap.schema.json](codemap.schema.json).

The other formats:

* **DGML:** opens natively in Visual Studio (Code Map / DGML editor), grouped project → namespace → type.
* **GraphML:** Gephi, yEd, Cytoscape, NetworkX.
* **Cypher:** import into Neo4j / Memgraph, then queries such as
  `MATCH p=(c:Class {name:'OrdersController'})-[:CALLS|INJECTS*1..6]->(r:Interface) RETURN p`.
* **Markdown:** an architecture report you can paste into a PR, a wiki or a prompt.

## How it works

1. `ProjectLoader` reads the solution and the `.csproj` files (with `Directory.Build.props`, `Compile Remove`,
   `ImplicitUsings`, `<Using>`, project and package references).
2. `CompilationFactory` builds a Roslyn compilation for each project in topological order:
   * framework references from the running runtime or, in the standalone executable, from the installed .NET or the
     runtime built into the program (`FrameworkLocator`), plus ASP.NET Core / WindowsDesktop when needed;
   * packages from `project.assets.json`;
   * projects as `CompilationReference`.
3. `TypeAnalyzer` + `ReferenceWalker` walk the syntax trees in parallel. They declare nodes and resolve every reference
   in the code through the semantic model into an edge of the right kind.
4. The derived steps:
   * `GraphMetrics` computes metrics, cycles and dead code candidates;
   * `Layering` computes the layers and upward dependencies;
   * `DependencyInjectionAnalysis` connects registrations with constructors;
   * `GitHistory` and `ChangeCouplingAnalysis` add churn, hotspots and hidden coupling.

   These steps can run again. `GraphPipeline.BuildRaw` keeps the raw graph (and the git history, read once), and
   `GraphPipeline.Derive` makes a finished map from it, or from a changed copy of it, as often as needed.
   `RawGraph.FromDerived` takes a saved `.codemap.json` back to its raw graph.
5. Exporters write the result; the HTML is the viewer with the JSON embedded.

Other languages plug in at step 3: a plugin returns the raw graph, and steps 4–5 are shared ([plugins.md](plugins.md)).

The analysis is "best effort": code that doesn't compile in isolation (e.g. packages not restored) is still mapped, and
unresolved symbols are simply skipped.

## Repository structure

```
src/CodeMap.Core      analyzer, graph model, metrics, exporters
  Languages/          languages: ILanguageAnalyzer (every language returns a raw graph), registry, C# (Roslyn)
  Languages/External/ language plugins: manifest, discovery, running the plugin program, checking its output
  Pipeline/           the shared part of the analysis: choosing languages, merging their graphs into one map, metrics, git, stats
  Loading/            .sln/.slnx/.slnf/.csproj → Roslyn compilations (no MSBuild, no build)
  Analysis/           declarations, reference walker, metrics, cycles, layers, DI, git (churn, change coupling), tags
  Insights/           findings and the health score, class metrics, call flows, GraphIndex (look-ups for all of them)
  Export/             JSON, DGML, GraphML, Cypher, Markdown, HTML, Mermaid
src/CodeMap.Server    the local app: API (ASP.NET Core), folder browser, cloning, cache, live mode
src/CodeMap.Mcp       the MCP server for AI agents (`codemap mcp`): session, tools, prompts, resources, rendering
src/CodeMap.Cli       the `codemap` tool (dotnet tool or standalone executable), embeds the built viewer
analyzers/typescript  TypeScript / JavaScript plugin (Node.js + TypeScript compiler API), copied to plugins/typescript
analyzers/python      Python plugin (Python's own ast, standard library only), copied to plugins/python
analyzers/cpp         C / C++ plugin (Node.js + tree-sitter as WebAssembly), copied to plugins/cpp
analyzers/swift       Swift plugin (Node.js + tree-sitter as WebAssembly), copied to plugins/swift
vscode/               VS Code extension: the map in a webview, code ↔ map navigation, live refresh, MCP for the editor's agent
viewer/               3D map: Vite + three.js + d3-force-3d + d3-hierarchy, built into a single HTML file
tests/CodeMap.Tests   xUnit tests of the analyzer, exporters and MCP server; Golden/ holds saved maps of the samples,
                      the Shop findings and diagrams, and the viewer's call flows the C# port must match
tests/mcp-smoke.mjs   `codemap mcp` as an agent uses it (CI and every release)
samples/              Shop (C#), shop-ts (TypeScript), shop-py (Python), shop-cpp (C and C++), shop-swift (Swift), Booking (C# and TypeScript: the mapping edge cases)
docs/                 format specification, JSON Schema, the plugin protocol, these pages
```

## Ideas for the future

* Architecture rules (e.g. "Domain must not depend on Infrastructure") with violations marked on the map. The
  automatically computed layers are a good starting point.
* An architecture diff between commits in the app, and as a comment on a PR. The MCP server's `compare` already does it
  for two maps.
* A VR/WebXR mode for the City view.
* Code ownership (authors from git) as the colour of districts.
* A Visual Studio extension with the map in an editor panel (VS Code already has one).
* Edges between languages: HTTP calls from TypeScript (`fetch`, `HttpClient`) to C# controller routes.
* More languages as plugins (Java, Go, Rust): the protocol is in [plugins.md](plugins.md).
