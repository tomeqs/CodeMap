# Changelog

## 0.7.0

- **The dependencies of one element, as a tree.** *Dependencies ↓* and *Impact ↑* in the details panel now also list everything the selected element depends on (or everything that depends on it), transitively: a tree over the whole map at the map's level, with the relationship kinds enabled in Filters and their weights. Each element appears once, under the one it was first reached from.
  - **Show only these** keeps the element and its tree on the map, in the Galaxy, Auto, City, Layers and Matrix views; *Show all* in the bar above the map brings the rest back.
  - **Copy as Markdown** gives an indented list with namespaces, relationships and `file:line`; **Save as JSON** writes the tree and every link between its elements (format `codemap-dependencies`, described in the viewer's documentation).
- **Hide elements to clean up the map.** *Hide* in the details panel, or `H`, takes the selected element off the map with its links; hiding a method also removes its calls from its type's links. *Filters › Hidden* shows them again, and search still finds them. What is hidden, projects included, is remembered for each map.
- **Panels can be made wider or narrower.** Drag the inner edge of the filters panel or the details panel (or use the arrow keys on it); a double-click gives the default width back. The widths are remembered.
- **Changing a filter keeps the filter list where it was.** Ticking a project or a relationship kind sent the list back to the top; now it stays, and the box keeps the keyboard focus. The details panel keeps its place too when the same element is shown again.

## 0.6.1

- **Security: mapping a folder could run a program named by the folder's own git configuration.** Found by reviewing 0.6.0. CodeMap reads git history by running git in the analyzed folder, and git obeys that folder's `.git/config`; a setting there could make git start a program. A repository prepared by someone else (an unpacked archive, for instance) could so run its author's code when it was mapped.
  - git is now started so that nothing in the folder's configuration starts a program or reaches the network, and by its full path: a file named `git` in the analyzed folder is never taken for it.
  - In Restricted Mode (a workspace you have not trusted) the extension does not read git history. Churn, hotspots and change coupling appear once you trust the workspace.
  - A partial clone (`git clone --filter=blob:none`) is no longer made to download file contents while its history is read. The map keeps commits, authors, age, hotspots and change coupling; churn is left out, and a warning says so.
  - For code you do not trust at all, turn git history off (the `codemap.gitHistory` setting, `--no-git`): then git is not run.
- **AI agents (MCP): `analyze` on a `package.json` or `tsconfig.json` gave an empty map rated 100 (A).** The file was read as a saved map. It is analyzed as code now, as a folder is. A JSON file that is not a saved map is refused with a message that says so, and a map without code has no grade ("nothing to score") in place of a perfect one.
- **TypeScript: projects made by create-vite and create-vue.**
  - Their `tsconfig.json` only refers to `tsconfig.app.json` and `tsconfig.node.json`, which hold the `@/` alias and `strict`. These are followed now. Before, imports through the alias made no edge, the imported files were listed as possibly unused, and the checks that need `strict` found nothing.
  - A component imported through an alias (`import HomeView from '@/views/HomeView.vue'`; `.svelte` and `.astro` too) is an edge. Only relative imports of components were.
  - An import through an alias that leads nowhere (an alias only the bundler knows, a missing file) is named in a warning. It used to be dropped without a word.
- **Qt translation files are not read as TypeScript.** C++ projects keep their translations as XML in files named `.ts`. qBittorrent has 122 of them: mapping it took 58 s and 2.8 GB of memory, and takes 9 s and 0.3 GB now.
- **Python: a package named in pytest's `testpaths` is not test code.** scikit-learn sets `testpaths = sklearn` (its doctests are in the package), so the whole library was tagged as tests and vanished from a map without tests. A `testpaths` folder is test code as a whole only when it is a folder of tests: most of its files have a test file name.

## 0.6.0

- **Swift**, as a fifth language, with nothing to install: the analyzer reads it with tree-sitter on VS Code's own Node.js, so an iOS or macOS app maps without Xcode, a Swift toolchain or a build, on any platform.
  - Targets from Swift packages (`Package.swift` is read, not run), Xcode projects and workspaces (Xcode 16's synchronized folders too), Tuist, XcodeGen and CocoaPods. A folder with both a package and an `.xcodeproj` of the same files is mapped by the package.
  - A map of targets, folders, types and members. Extensions join their type (a type extended in a second file has both places); extensions of types from outside (`extension String`) are grouped per folder; free functions and top-level code sit in a module per file.
  - Calls told apart by their argument labels (`add(_:)` and `add(_:quantity:)` are two nodes), then by their arguments' types; closures typed from the parameter they are passed to; leading-dot members (`.paid`, `.init(…)`) from the type the context expects. Inheritance, protocol conformance (also from an extension), overrides, `init` injection, property types, `throw` and `catch`; a protocol call reaches its implementations in the Flow view, and a call that cannot be told gives no edge.
  - XCTest and Swift Testing; SwiftUI views as components, `App` as an entry point, `@Environment` / `@EnvironmentObject` in the DI view, `#Preview`; UIKit / AppKit view controllers, `@IBAction` handlers, `@IBOutlet` and `@objc` members kept from the dead-code list; Vapor routes with their full paths (through `grouped`, `group` and route collections), middleware and Fluent models.
  - Checks inside functions (`--checks`): `try!`, `as!`, a dropped `try?`, an empty `catch`, an implicitly unwrapped property, `DispatchQueue.main.sync` on the main queue, a stored closure capturing `self` strongly, a `fatalError("TODO")` left in, and the shared ones (unreachable code, `x = x`, constant conditions…).
  - *Show in Code Map* and *Show Call Flow* work in Swift files, the map follows changes to sources, `Package.swift` and Xcode projects (not `.build`, `DerivedData` or `Pods`), and *Choose What to Analyze…* offers the Xcode projects and workspaces.
  - Tested on real repositories: Alamofire, swift-argument-parser, Vapor, Kingfisher, swift-composable-architecture, swift-nio, Ice Cubes (SwiftUI), Wikipedia iOS (UIKit, Xcode) and SwiftHub (CocoaPods). Each maps in 2–15 s (Wikipedia iOS, 1,600 files, in 15 s); 72–90% of the calls to their own code are resolved. Calls of Swift's and Apple's own API are told apart from the code's, what other targets add to a type is found, a workspace's apps reach the framework another project builds, and documentation catalogs' tutorial code (`*.docc`) is left out.

## 0.5.1

- **C and C++: code that was read wrongly.** Found by reviewing 0.5.0.
  - Constants named like export macros (`AF_LOCAL`, `RTLD_LOCAL`, an enumerator `VIS_HIDDEN`) were erased from expressions and enums, and a class named in capitals and marked `final` (`class AABB final`) was missing from the map.
  - One `#define private public` in a test file made every private member of the repository public, so none of them could be reported as unused.
  - Macro calls inside expressions were erased (`foo(a,⏎ MAX(b, c)⏎)` lost an argument, `EXPECT_TRUE(ok)⏎ << "why"` its first half), and a comment begun on a `#define` line and continued below it was read as code.
  - Tests over a list of types (`TEST_CASE_TEMPLATE`, `TEMPLATE_TEST_CASE`) are tests on the map and no longer hide the tests after them.
  - `__attribute__((fallthrough))` marks a case that runs on by intent, a function used only by a macro with `"\n"` in its body is not reported as unused, and a file starting with a byte order mark keeps its first line.
  - Large repositories: include guards are no longer treated as macros to apply. With 20,000 headers, preparing each file took about 180 times longer than it should.
- **C and C++: projects.**
  - CMake targets made in a loop or by the project's own function (`foreach(t …) add_executable(${t}_test …)`, googletest's `cxx_library(gtest …)`) are projects under their real names. In 0.5.0 they became one project with an unprintable name: fmt now shows its 36 targets, not 16, and googletest its libraries and tests.
  - Opening an Unreal `.uproject` maps the project (it gave an empty map), and a C++ solution in the `.slnx` format is accepted.
  - A solution kept apart from its code says which folder to open, where it used to give an empty map without a word.
  - A CMake file with a no-break space between arguments no longer stops the analysis, `CMAKE_CURRENT_LIST_DIR` is right inside an included file, and dependencies commented out in an Unreal `Build.cs` are no longer shown as libraries.
  - Large repositories: files are assigned to projects through an index of folders. 40,000 files in 400 projects took 30 s, now 0.2 s.
- **C and C++: the map and the checks.**
  - Several programs in one folder are apart again. They were merged into one `main` holding every program's calls, and structs of one name into one with the fields of all (Redis's four `aeApiState`, one per platform).
  - A field or a constant read only where a variable is declared (`int sum = base_;`, `int buf[kSize];`) counts as used.
  - Checks: `toString()` and `valueOf()` are not unsafe C functions; a virtual call in a lambda that a constructor hands on, a pointer deleted in a lambda or given to a `unique_ptr`, and an enum or `HRESULT` caught by value are no longer reported.
  - Large repositories: looking a name up no longer takes longer with every project. 400 files in 400 projects resolved in 11 s, now 0.4 s.
- **Saving a C# file in a folder named `build`, `Binaries` or `Intermediate` refreshes the map again.** 0.5.0 took these folders for build output whatever the language.

## 0.5.0

- **C and C++**, as a fourth language, with nothing to install: the analyzer reads them with tree-sitter on VS Code's own Node.js, so code maps without its compiler, its dependencies or a configured build.
  - Projects from CMake targets (with their links), Visual Studio projects and solutions, Unreal Engine modules, and folders with other build files (Makefile, meson, Bazel).
  - A map shaped like C#'s: namespaces, classes and members; code outside namespaces (all of C) grouped by folder; free functions in a module per header and source pair. A declaration in a header and its definition in a `.cpp` are one node with both places.
  - Calls, inheritance, overrides (a pure virtual call reaches its implementations in the Flow view), constructor injection, fields and the types in signatures, resolved from the types the code declares; a call that cannot be told gives no edge.
  - GoogleTest, Catch2, doctest, Boost.Test and Qt Test; Qt's signals, slots, `connect` and `Q_PROPERTY`; Unreal's `UCLASS`, `UFUNCTION` called from Blueprints and `UINTERFACE`.
  - Checks inside functions (`--checks`): a case falling through, a missing virtual destructor, `delete` against `new[]`, a lock that unlocks at once, returning the address of a local, and more.
  - *Show in Code Map* and *Show Call Flow* work in C and C++ files, the map follows changes to sources, headers and build files, and the keyboard shortcut now works in Python files too.
  - Tested on real repositories: fmt, spdlog, nlohmann/json, GoogleTest, Catch2, LevelDB, Redis, the SQLite amalgamation (250,000 lines in one file, mapped in under 8 s), qBittorrent (Qt) and an Unreal Engine game. Each maps in 1–12 s; 75–99% of the calls to their own functions are resolved (a third in nlohmann/json, whose calls mostly go through template parameters). Macros the projects define for namespaces, templates, `try` / `catch` and attributes are read, functions only macros name are not reported as dead, and private members that template code may reach are tagged *maybe used*.

## 0.4.2

- **Opening the map no longer leaves the camera inside it.** The map shows the last graph at once and the fresh analysis a moment later; when that second load came before the first layout had settled, the camera stayed in the small starting ball, with oversized, washed-out planets. The same happened when a file was saved during the first layout.
- **A save that changes nothing leaves the map alone.** The same graph is not loaded again (also right after opening, when nothing changed since the last time), and a graph with the same units and links takes its new numbers in place: no new layout, no unfolding, the selection stays. Only a change of structure lays the map out again.
- **Shortcuts are plain keys.** Ctrl/Cmd+C (copying a name from the details) switched to the City, Ctrl+1 changed the level, Cmd+Z toggled the semantic zoom; typing in a text area did the same.
- **One analysis at a time.** A save or Refresh while the Python interpreter was still being looked up started a second analyzer next to the first, and the older result could win.
- **Folders and renames refresh the map**: creating, deleting, moving or renaming a folder of sources, renaming a file, and a save during the first analysis (it was dropped). *Show in Code Map* and *Show Call Flow* asked while the map was starting are no longer lost when the fresh analysis arrives first.
- **Lighter at rest and on hover.** Labels are laid out when the camera, the units or the selection change instead of on every frame; hovering reads the unit's own links, builds the tooltip once per unit, and the quiet flow of particles no longer jumps when the pointer leaves a unit.
- In the browser app, a live update of one project no longer replaces another project that was opened meanwhile.
- **Git history when the folder is reached by another path.** Churn, authors and hotspots were empty when the map's folder was opened through a symbolic link or, on Windows, with the drive letter in the other case. Change coupling reads the same history.
- **Refactoring proposals and simulations are faster on large maps.** Candidates are scored worst problems first and only within the time budget, kinds that were not asked for are not searched, and an MCP client can cancel the search.
- **MCP server**: files changed while an analysis runs again stay marked as changed (a stale map read as fresh); a baseline written to disk comes back when it is used, and `v1.0` and `v1_0` no longer share one file; `render_map` keeps one page instead of every map it ever rendered.
- **DI lifetimes**: each registration keeps its own lifetime (the last registration of a service is the one injected), and a class registered more than once is checked as the longest-lived of them.
- **Python projects with many tests are read faster.** What a pytest fixture gives a test is worked out once per fixture: 17.7 s became 0.66 s on 1000 tests.
- **Python edges no longer depend on the order the modules are read in** when look-ups go in a circle: functions that return each other, modules that `import *` from each other, a base class in an import cycle.
- **Python corrections**: a folder without `__init__.py` is a package of its own in each project; `self.x = …` no longer hides a name in the class body (`self.list = lines` turned `list[Line]` into the field); `a, b = f()` at module or class level counts as a call to `f`; a relative import that leaves the top package is refused, as Python refuses it; `# noqa` and signatures after a form feed are found on the right line; a `return` in nested `finally` blocks is reported once.
- **TypeScript corrections**: an arrow function's parameter and return types are no longer counted again as `uses`; `overrides` matches static members against the base's static side and handles quoted names; `while (1)` is not reported as a constant condition.

## 0.4.1

- **Switching views no longer stalls.** Each view brought lights of its own, and the lights are part of the shaders, so every switch (also back to a view seen before, and between Types and Auto) compiled the shaders of the whole map again: up to a second or more without a frame, longer on Windows. One set of lights now serves every view, and the city, the matrix and the layers keep their meshes and materials from one build to the next. The first click on a planet no longer compiles the selection's halo either.
- **A level switch frames the new level** (e.g. Folders → Files), also after the map was turned or zoomed. The camera used to stay where it was, so the files spread out of the screen and the planets looked oversized and washed out.

## 0.4.0

- **Python**, as a third language next to C# and TypeScript / JavaScript, with nothing to install: the analyzer reads it with Python's own parser (Python 3.9 or newer, the standard library alone), on the interpreter the Python extension chose for the workspace (`codemap.pythonPath` sets another one). Projects (`pyproject.toml`, `setup.py`, requirements files) or folders of scripts, packages and modules, with calls, inheritance, Protocols, imports and re-exports resolved from the code itself, and the metrics, cycles, layers and dead code of the other languages.
  - **Frameworks**: FastAPI, Flask, Django and Django REST framework routes with their full paths start the call flows; FastAPI's `Depends` is in the DI view, with its lifetimes and captive dependencies; SQLAlchemy and Django models, Celery tasks, click and typer commands, pytest fixtures.
  - **Checks inside functions** (and in the MCP server): forgotten `await`s, blocking calls in `async def`, bare or swallowed `except`s, `return` in `finally`, mutable default arguments, `== None`, `is` with literals, unused imports and variables…
  - *Show in Code Map* and *Show Call Flow* work in `.py` files, and the map follows changes to Python files.
  - Tested on real repositories (requests, httpx, Flask, microblog, the full-stack FastAPI template, djangoproject.com, Celery, Saleor): pytest fixtures give test parameters their types, SQLAlchemy 2.0's `select()` gives its model, a framework is recognised in its own repository, an example folder named like a package (`examples/pydantic/`) no longer hides it, pytest's `testpaths` are test code, configuration modules and what they name by dotted path (Sphinx extensions, Celery and Django settings) are used, scripts nothing imports are entry points, and private members that code without types may reach are not reported as unused. Saleor's 2,600 modules map in about half a minute.

## 0.3.0

- **An MCP server for AI agents**, `codemap mcp`. The extension offers it to Copilot's agent mode in VS Code (1.101 or newer) and to the Cursor agent by itself, in trusted workspaces (`codemap.mcpServer` turns it off). *CodeMap: Copy MCP Server Configuration* gives the configuration for Claude Code, Claude Desktop and other agents, and *CodeMap: Add MCP Server to Workspace* writes it to `.cursor/mcp.json` or `.vscode/mcp.json`. With it, an agent can:
  - **read the structure** before changing the code: overview of the projects and namespaces with their coupling, instability and layer, any node with what it uses and what uses it, why A depends on B (the references, `file:line`), call flows from the entry points, Mermaid diagrams.
  - **find problems, with evidence**: cycles with their cheapest cut, tangles, hubs, god classes, feature envy, hidden change coupling, shotgun surgery, hotspots, layer violations (computed and by convention), SDP and main-sequence zones, oversized types and methods, DI mistakes (captive dependencies, circular registrations, over-injection), dead code. Each finding has a stable id, its nodes, locations, evidence and a suggestion. A **health score** (A–E) shows how each part counts.
  - **find mistakes inside function bodies**, C# and TypeScript / JavaScript: swallowed exceptions, `throw ex`, `async void`, `.Result` / `.Wait()`, floating promises, `forEach(async …)`, unreachable code, self-comparisons, duplicate `case`s, loose equality, and the compiler's own warnings that point at bugs (nullable warnings only where the project enables them). `codemap --checks` adds them to the map's file too.
  - **get refactorings**: break a cycle, invert a layer violation, move a type or an envious method, split a god class along its groups of members, merge a tiny namespace, delete dead code, fix a DI lifetime. Each with steps in the code, its cost, and what it would fix, checked by a simulation.
  - **try changes first**: `simulate` applies moves, merges, removed or inverted dependencies, extracted interfaces, splits and lifetime changes to a copy of the map and shows what they change.
  - **compare** two maps (a baseline and the code after the edits): score, findings, cycles, dependencies, moved and renamed types and namespaces.
  - **look at the map**: `render_map` returns PNG pictures of any view (galaxy, city, layers, DI, flow, matrix), with a node, a path, a cycle, a DI issue or a finding lit up, drawn in a headless Chrome, Edge or Chromium that closes with the server.

## 0.2.4

- The map starts in editors without WebGL 2 (Cursor or VS Code with hardware acceleration off, a machine without a GPU): it draws with WebGPU instead, whichever renderer is set, rather than failing with "Cannot read properties of null (reading 'getSupportedExtensions')". With neither WebGPU nor WebGL 2, it says so and offers *Open in Browser*.
- C# maps are more accurate:
  - Dependencies that were missing now show up: generic arguments of base types (`IRepository<Order>`), property patterns (`is { Status: … }`), and code under `#if NET6_0_OR_GREATER` or similar SDK symbols. `nameof(Method)` no longer counts as a call.
  - Project files are read the way MSBuild reads them: `Compile` `Remove`/`Include` in order, conditions on the target framework, `EnableDefaultItems=false`. An unreadable subfolder, or a build running at the same time, no longer drops a project.
  - DI: `TryAdd*` of a service that is already registered is ignored, as in the container. Keyed services match `[FromKeyedServices]`. `AddDbContext`'s lifetime argument is applied, and `AddSingleton(typeof(I), instance)` is read correctly. An override after `AddServiceDefaults()`-style extensions in another file wins. Each call of a fluent chain has its own line.
- TypeScript and JavaScript maps are more accurate:
  - A folder or a single file inside a package maps with that package (it used to come out empty or under another name). A workspace package that was built is still read from its sources, so the links between packages stay. Path aliases (`@/…`, `~/…`, tsconfig `paths`) no longer show up as npm packages.
  - Functions put into an object by shorthand (`{ list, place }`) are referenced, so they are no longer reported as unused. `super(…)` reaches the base class' constructor in another package. Overloaded functions keep their size, and Angular components and Nest modules no longer show part of their decorator as their signature.
  - Express: chained routes (`router.route('/x').get(…).post(…)`) and apps or routers typed `express.Express` / `express.Router` are found, and a handler's complexity is counted once.
- Plugins: a broken plugin manifest is reported instead of stopping every analysis, plugins are never loaded from a relative folder (such as the analyzed repository), and a plugin's graph with a parent cycle no longer hangs the analysis.
- Tested on real repositories (eShopOnWeb, eShop, Polly, CleanArchitecture, marten, TanStack Query, excalidraw and the NestJS, Angular and Express "RealWorld" apps), which brought these fixes:
  - C# projects follow MSBuild's imports: `<Import>`ed props files, `Directory.Build.targets` (global usings, test packages), `GetPathOfFileAbove`, `Exists()` conditions and central package versions (`Directory.Packages.props`). A net9/net10 project is mapped with its own framework version when it is installed, unrestored `Microsoft.Extensions.*` packages are backed by the installed framework, and Blazor WebAssembly apps are applications.
  - C# references: when the compiler cannot pick an overload, the one that fits the arguments is used; explicit implementations (`IDisposable.Dispose`) are never "unused". A class is a controller only with ASP.NET evidence, not because of its name. Razor pages and Blazor components (with their `[Inject]` properties) are DI consumers, and the members their markup uses are not "unused".
  - C# DI: closed generic services match their own registrations (`ILookup<Kind>` no longer gets `ILookup<Brand>`'s), factories register what they return (also a cast forward, `sp => (Custom)sp.GetRequiredService<Base>()`), and services from unrestored packages still match by name.
  - TypeScript references: variable annotations (`const Badge: Renderer<Props>`), type parameter constraints and defaults, `require()` variables, top-level code without calls, default exports, parameter decorators and default values, `.d.ts` files next to the code, and symbolic links. JSX closing tags no longer add calls; a constructor injects only its parameter's own type.
  - TypeScript packages and frameworks: entry points from `module` and `exports`, `config` and `barrel` files, `.vue` / `.svelte` / `.astro` files with the imports of their scripts, SvelteKit's `$lib`, file-based routes (Next.js, SvelteKit, SolidStart, Astro, Nuxt), workspace exclusions, more test folders, chained Express routers, Angular standalone providers, and Nest's global prefix.
  - Output: a standalone HTML map opens even when the code holds `<!--<script`; a shallow git clone is reported (its history metrics see only a few commits) and a type over several files counts each commit once; `--types-only` keeps DI references and stats consistent; the warning about unresolved imports says which ones.

## 0.2.3

- New **Matrix** view (`M`): a dependency structure matrix in 3D. Who uses whom, layers along the diagonal, cycles as framed blocks, and the dependencies against the layers in red above the diagonal.

## 0.2.2

- First version on the VS Code Marketplace and Open VSX, as **CodeMap 3D** (`tomeqs.codemap-3d`): the name `codemap` is taken there.
  If you installed an earlier `.vsix`, uninstall *CodeMap* first: both register the same commands. Settings (`codemap.*`) stay as they are.

## 0.2.1

- CodeMap is open source under the MIT license.
- The analyzer is on NuGet: `dotnet tool install -g CodeMap.Tool`.

## 0.2.0

- TypeScript and JavaScript: packages, folders, files and their declarations on the map, with imports, calls, routes (Express, NestJS) and the NestJS / Angular DI containers. Runs on the Node.js inside VS Code; setting `codemap.nodePath` for another one.
- A workspace with C# and TypeScript / JavaScript can be mapped as a whole: one map with both. *CodeMap: Choose What to Analyze…* (was *Choose Solution…*).
- *Show in Code Map*, *Show Call Flow* and `Ctrl+Alt+M` work in TypeScript and JavaScript files; `package.json` and `tsconfig.json` open a map from the Explorer; saving them or a source file refreshes the map.
- The map draws with WebGPU (Metal, Direct3D 12, Vulkan) where VS Code supports it and WebGL 2 otherwise; setting `codemap.renderer`.
- The force layout runs in a worker: large solutions lay out much faster and the editor stays responsive.
- The map draws nothing while nothing moves (less CPU, GPU and battery).
- With WebGPU the force layout runs in compute shaders, on a grid for big maps: up to 100,000 units per level.
- Much faster on big solutions: link aggregation, semantic zoom and automatic layers (20,000 types: 37 s → 0.13 s).
- Living map: glowing, breathing node coronas; a twinkling sky with nebulae; comets flowing along links (also at rest); new graphs burst out of their centre and city buildings rise; a wave of light runs out from a selected node. Appearance → Motion: Living / Calm (battery) / Off.
- Links in focus show moving dashes; a particle density setting.
- Fixed: in the Auto (semantic zoom) view, opened clusters drew all their units at one point.
- The browser viewer has an AR glasses mode (side-by-side 3D for XREAL 1S / One / One Pro); it is not available inside VS Code, where the map cannot go full screen on the glasses.

## 0.1.0

- Code map of the workspace's C# solution in an editor tab: Galaxy, City, Layers, DI, Flow and Auto zoom views.
- Open a symbol's code from the map; show the method or type under the cursor on the map (`Ctrl+Alt+M`); call flow and sequence diagram of the method under the cursor.
- Live refresh on save, cached map for an instant start, Mermaid and JSON saved through VS Code.
