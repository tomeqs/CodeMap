# CodeMap JSON: specyfikacja formatu (wersja 1.1)

Plik `*.codemap.json` opisuje kod jako **graf skierowany**:

* **węzły** (`nodes`) to elementy kodu: projekty, paczki, namespace’y, typy i ich składowe;
  inne języki niż C# mają swoje odpowiedniki (w TypeScripcie: paczki, foldery, pliki i deklaracje), patrz [Poziomy i języki](#poziomy-i-języki);
* **drzewo zawierania** budują pola `parent` (projekt → namespace → typ → typ zagnieżdżony / składowa);
* **krawędzie** (`edges`) to wszystkie pozostałe relacje, każda z rodzajem (`kind`) i wagą (`weight`).

Krawędź `contains` nie jest zapisywana jawnie, bo wynika z pól `parent`. Eksportery GraphML, DGML i Cypher ją materializują.

JSON Schema: [`codemap.schema.json`](codemap.schema.json).

## Dokument

| Pole | Typ | Opis |
|---|---|---|
| `format` | `"codemap"` | znacznik formatu |
| `version` | `"1.1"` | wersja formatu; nowe pola mogą się pojawiać bez zmiany wersji głównej (1.1 dodała `level`, `language`, `source.languages`, nowe rodzaje węzłów i `imports`) |
| `generator` | `{ name, version }` | narzędzie, które wygenerowało plik |
| `generatedAt` | ISO 8601 | czas analizy |
| `source` | obiekt | `path` (analizowany plik/katalog), `root` (katalog bazowy dla ścieżek plików), `kind` (`solution`/`project`/`directory`/`file`), `name`, `languages` (języki w mapie, patrz niżej), opcjonalnie `git` (`branch`, `commit`, `commitsAnalyzed`, `since`, `shallow: true` dla płytkiego klonu, z ostrzeżeniem, bo metryki historii widzą wtedy tylko jego commity) |
| `stats` | `{ string: int }` | liczniki: `projects`, `namespaces`, `types`, `members`, `edges`, `lines`, `files`, `cycles`, `edges.<kind>`… |
| `nodes` | `Node[]` | węzły |
| `edges` | `Edge[]` | krawędzie |
| `analysis` | obiekt | wnioski: `cycles`, `hotspots`, `mostComplex`, `mostDepended`, `unusedCandidates`, `layers`, `changeCoupling`, `di`, `diagnostics`, `warnings` |

## Węzeł (`Node`)

| Pole | Wymagane | Opis |
|---|---|---|
| `id` | ✔ | stabilny identyfikator (patrz niżej) |
| `kind` | ✔ | rodzaj węzła |
| `level` | | poziom mapy: `project`, `namespace`, `type`, `member`; bez niego poziom wynika z `kind` (tak jest w C#), języki, w których ten sam rodzaj leży na innym poziomie, podają go zawsze |
| `name` | ✔ | krótka nazwa (`Order`, `Repository<T>`, `AddLine`, `this[]`) |
| `fullName` | | pełna nazwa (`Shop.Domain.Orders.Order`) |
| `parent` | | id węzła nadrzędnego |
| `project` | | id projektu, w którym zadeklarowano element |
| `language` | | tylko projekty i paczki: id języka z `source.languages` (np. `csharp`) |
| `namespace` | | namespace (tekst) |
| `accessibility` | | `public`, `internal`, `protected`, `private`, `protected internal`, `private protected` |
| `modifiers` | | np. `static`, `abstract`, `sealed`, `partial`, `async`, `virtual`, `override`, `readonly`, `const`, `extension`, `required`, `init` |
| `signature` | | deklaracja w składni C# (`public Task<Order?> FindAsync(Guid id, CancellationToken ct = default)`); dla projektów: SDK · TFM · OutputType; dla paczek: wersja |
| `baseType` | | pełna nazwa klasy bazowej (także zewnętrznej, np. `Microsoft.AspNetCore.Mvc.ControllerBase`) |
| `location` | | `{ file, line, endLine }`; `file` jest względny do `source.root`, z `/` jako separatorem; linie liczone od 1 |
| `extraLocations` | | pozostałe deklaracje: typów `partial` w C#; w innych językach także deklaracje składowych (przeciążenia w TypeScripcie, setter właściwości w Pythonie, w C++ deklaracja w nagłówku obok definicji w pliku `.cpp`) |
| `attributes` | | nazwy atrybutów bez sufiksu `Attribute` (`ApiController`, `Fact`) |
| `tags` | | role i wnioski (patrz niżej) |
| `doc` | | pierwsze zdania `<summary>` z dokumentacji XML |
| `external` | | `true` dla elementów spoza analizowanego kodu (BCL, NuGet) |
| `metrics` | | `{ nazwa: liczba }` (patrz niżej) |

### Rodzaje węzłów

| Poziom | `kind` |
|---|---|
| projekt | `project`, `package` (NuGet), `assembly` (kontener typów zewnętrznych) |
| namespace | `namespace` (osobny węzeł dla każdej pary projekt + namespace) |
| typ | `class`, `interface`, `struct`, `record`, `recordStruct`, `enum`, `delegate` |
| składowa | `method` (także operatory, destruktory, top-level statements), `constructor`, `property` (także indeksery i właściwości pozycyjne rekordów), `field`, `event` |

Inne języki mogą używać też `module` (plik), `function`, `typeAlias`, `variable` i własnych rodzajów
(camelCase); węzeł rodzaju spoza tabeli powinien mieć `level`.

### Poziomy i języki

Mapa ma zawsze cztery poziomy: `project` → `namespace` → `type` → `member`. Każdy język mówi, czym one u niego są:
`source.languages` to lista `{ id, name, levels, external }`, gdzie `levels` podaje dla każdego poziomu nazwę w liczbie
pojedynczej i mnogiej, a `external` nazywa kod spoza analizy. Viewer bierze stąd napisy (przyciski poziomów, licznik w rogu).

| Język | `project` | `namespace` | `type` | `member` | `external` |
|---|---|---|---|---|---|
| C# (`csharp`) | Project / Projects | Namespace / Namespaces | Type / Types | Member / Members | BCL / NuGet |
| TypeScript (`typescript`) | Package / Packages | Folder / Folders | File / Files | Declaration / Declarations | npm packages |
| Python (`python`) | Project / Projects | Package / Packages | Module / Modules | Declaration / Declarations | PyPI packages |
| C/C++ (`cpp`) | Project / Projects | Namespace / Namespaces | Type / Types | Member / Members | libraries |
| Swift (`swift`) | Target / Targets | Folder / Folders | Type / Types | Member / Members | packages |

W TypeScripcie jednostką mapy jest plik (`module`, `level: "type"`), a klasy, interfejsy, funkcje, aliasy typów
i stałe są jego składowymi (`level: "member"`); metody klasy mają ją za `parent` i też są składowymi. Metryki pliku
liczą się z najgłębszych składowych (metod, funkcji), a klasa dostaje swoje. Paczki i foldery to zwykłe węzły
`project` i `namespace` (folder jest jeden na ścieżkę, jak namespace w C#).

W Pythonie jednostką mapy jest moduł (`module`, plik `.py`, `level: "type"`), a namespace’ami są pakiety (nazwa z kropkami,
np. `shop.orders`, a moduły bez pakietu leżą w `(root)`). Klasy, funkcje i zmienne modułu to jego składowe, metody,
właściwości i pola klasy mają ją za `parent`. Id: `py:project:<projekt>`, `py:ns:<projekt>/<pakiet>`,
`py:<projekt>:<ścieżka pliku>`, `…#Klasa.metoda`, kod na poziomie modułu `…#(top-level)`, paczki `py:pypi:<nazwa>`;
`fullName` to pełna nazwa z kropkami (`shop.orders.service.OrderService.place`).

W C i C++ mapa ma kształt C#: projekty (targety CMake, projekty Visual Studio, moduły Unreal Engine, foldery z innym plikiem
budowania) → namespace’y C++ → typy (`class`, `struct`, także unie z modyfikatorem `union`, `enum`, `interface` dla klasy
samych czystych funkcji wirtualnych bez danych) → składowe (`method`, także destruktory `~Order` i operatory, `constructor`,
`field`, `property` z `Q_PROPERTY`). Kod spoza namespace’ów (cały C i część C++) leży w namespace’ach nazwanych od folderu
(`net/`, z ukośnikiem na końcu; folder projektu to `(global)`), a funkcje wolne, zmienne globalne i aliasy w węźle `module`
(`level: "type"`) na każdą parę nagłówek + plik źródłowy (`orders.h` + `orders.cpp`) w danym namespace’ie. Deklaracja
i definicja to jeden węzeł: `location` to definicja, `extraLocations` deklaracja; klasa ma w `extraLocations` pliki ze swoimi
definicjami. Id: `cpp:project:<projekt>`, `cpp:ns:<projekt>/<namespace>` (`a::b`, albo folder `src/net/`),
`cpp:<projekt>:<pełna nazwa>` (`cpp:shop:shop::Order`), składowe z typami parametrów tak jak w deklaracji
(`…::Order::addLine(const Product&,int)`), funkcje wolne `cpp:<projekt>:file:<ścieżka bez rozszerzenia>#<namespace>::<nazwa>(…)`,
biblioteki `cpp:lib:<nazwa>` (`cpp:lib:Qt6::Widgets`). Modyfikatory: `static`, `virtual`, `override`, `abstract`, `sealed`
(`final`), `const`, `constexpr`, `inline`, `extern`, `explicit`, `union`, `signal` (sygnał Qt), `nodiscard`.

W Swifcie mapa ma kształt target → folder → typ → składowa: projekty to targety (Swift Package Manager, Xcode, Tuist,
XcodeGen, podspec CocoaPods, a dla plików poza nimi folder), namespace’y to foldery w targecie (`Orders`; pliki na samej
górze targetu leżą w namespace’ie o nazwie targetu), typy to `class` (także `actor` z modyfikatorem `actor`), `struct`,
`enum`, `interface` (protokół), `extension` (rozszerzenie typu spoza mapy, jedno na target i folder) i `module` (funkcje
wolne, zmienne globalne, kod na najwyższym poziomie i bloki `#Preview` jednego pliku), a składowe to `method` (także
`deinit`), `constructor` (`init`), `property` (właściwości obliczane i `subscript`), `field` (przechowywane `let` / `var`),
`typeAlias` (`typealias`, `associatedtype`), a w `module` także `function` i `variable`. Rozszerzenie typu z mapy łączy
się z nim: jego składowe i protokoły należą do typu, a plik rozszerzenia trafia do `extraLocations` typu. Id:
`swift:project:<target>`, `swift:ns:<target>/<folder>`, `swift:<target>:<typ>` (zagnieżdżone `Order.Line`), składowe
z etykietami argumentów (`swift:Shop:Order.addLine(_:quantity:)`; typy parametrów tylko wtedy, gdy dwa przeciążenia mają
te same etykiety: `add(_:Line)`; składowa statyczna o nazwie i etykietach składowej instancji dostaje `#static`),
`swift:<target>:extension:<folder>/<typ>`, `swift:<target>:file:<ścieżka bez rozszerzenia>`, paczki `swift:pkg:<nazwa>`.
`open` i `public` to `public`, `package` i `internal` to `internal`, `fileprivate` i `private` to `private`; `open`,
`package` i `fileprivate` zostają też modyfikatorami. Inne modyfikatory: `static`, `final`, `override`, `mutating`,
`async`, `throws`, `lazy`, `weak`, `nonisolated`, `required`, `convenience`, `private(set)`…; atrybuty (`@MainActor`,
`@Published`, makra) są w `attributes`.

Mapa kilku języków (np. folder z solucją C# i aplikacją TypeScript) ma wszystkie w `source.languages`, a projekty i paczki
każdego mają swój `language`.

### Identyfikatory

* symbole C# używają **documentation comment ID**, tych samych co w plikach XML docs:
  `T:Ns.Type`, `T:Ns.Generic`1`, `M:Ns.Type.Method(System.Int32)`, `M:Ns.Type.#ctor`, `P:Ns.Type.Prop`, `F:Ns.Type._field`, `E:Ns.Type.Changed`;
* typy `file` (widoczne tylko w swoim pliku) mają po nazwie typu `~` i nazwę pliku bez rozszerzenia, tak samo ich
  składowe i typy zagnieżdżone: `T:Ns.Helper~FileB`, `M:Ns.Helper~FileB.Go`, `T:Ns.Helper~FileB.Inner`; dwa
  `file class Helper` z różnych plików są więc różnymi węzłami;
* gdy ten sam ID występuje w dwóch assembly, kolejne dostają sufiks `@NazwaAssembly`;
* projekty: `project:<Nazwa>`; namespace’y: `namespace:<Projekt>/<Namespace>` (namespace globalny to `(global)`);
* paczki: `package:<Id>`; assembly zewnętrzne: `assembly:<Nazwa>`.

### Tagi

| Tag | Znaczenie |
|---|---|
| `controller`, `dbcontext`, `repository`, `service`, `handler`, `hosted-service`, `middleware`, `hub`, `exception`, `attribute`, `options`, `dto`, `validator`, `factory`, `extensions` | rozpoznane role (dziedziczenie, interfejsy, atrybuty, konwencje nazw) |
| `page`, `component` | C#: strona Razor (`PageModel` albo code-behind pliku `.cshtml`) i komponent Blazora (`ComponentBase` albo code-behind pliku `.razor`); ich składowe nie są „nieużywane”, bo używa ich markup. `component` także dla komponentów Angulara, widoków SwiftUI i kontrolerów, widoków i komórek UIKit / AppKit |
| `test`, `test-project` | klasa/metoda testowa, projekt testowy; w TypeScripcie także pliki w `test/`, `tests/`, `__tests__/`, `__fixtures__/`, `__testfixtures__/` oraz `*.test-d.ts`; w Pythonie `test_*.py`, `*_test.py`, `tests.py`, `conftest.py`, pliki w `tests/` i klasy `TestCase`; w C++ testy GoogleTest, Catch2, doctest, Boost.Test i Qt Test, pliki w `test/` / `tests/` i `*_test.cpp`, targety CMake linkujące framework testów; w Swifcie `XCTestCase` z metodami `test…`, `@Test` i `@Suite` (Swift Testing), `PreviewProvider` i `#Preview`, targety testów, pliki w `Tests/` i `*Tests.swift` |
| `entity` | model ORM: Django, SQLAlchemy (także Flask-SQLAlchemy i SQLModel z `table=True`); w Swifcie `Model` Fluenta |
| `entrypoint` | `Main`, top-level statements, projekt wykonywalny; w C/C++ `main` (i `WinMain`, `DllMain`…), funkcje Unreal wołane z Blueprintów i przez sieć, tryby gry; w Swifcie typy `@main` z `main()`, kod na najwyższym poziomie `main.swift`, `App` SwiftUI, delegaty aplikacji i sceny, `boot(routes:)` kolekcji tras Vapora, targety wykonywalne; w TypeScripcie pliki z `main`, `module`, `bin` i `exports` w package.json (bez warunków `types`), pliki uruchamiające kod, których nikt nie importuje, i pliki, które framework ładuje sam (Next.js, SvelteKit, SolidStart, Astro, Nuxt) |
| `route` | trasa HTTP (Express, NestJS; w Pythonie FastAPI, Flask, Django i Django REST framework, w Swifcie Vapor, z pełną ścieżką na początku `doc`) albo plik trasy w routingu plikowym (`app/**/page.tsx`, `pages/**`, `+page.svelte`, `src/routes/**`, `server/api/**`) |
| `config`, `barrel` | TypeScript: konfiguracja narzędzia w katalogu paczki (`vite.config.ts`, `.eslintrc.cjs`) i plik złożony tylko z importów i re-eksportów (`index.ts` folderu); Python: `setup.py`, `noxfile.py`, `docs/conf.py`, ustawienia Django, `__init__.py` tylko z importami |
| `init` | Python: `__init__.py` z kodem, który wykonuje się przy imporcie pakietu |
| `maybe-used` | C++: metoda `Q_INVOKABLE` (woła ją QML). Swift: składowa `@objc`, `@IBOutlet`, `@NSManaged` (sięga po nią runtime Objective-C albo Interface Builder) i prywatna składowa, której nazwa pada na obiekcie nieznanego typu. Python: prywatna składowa, której może używać kod, którego analiza nie śledzi: jej nazwa pada na obiekcie nieznanego typu albo w `getattr`, albo to metoda klasy dziedziczącej po klasie spoza analizy (która może ją wołać jako hook); nie jest zgłaszana jako nieużywana |
| `generated` | `[GeneratedCode]`, `[CompilerGenerated]` |
| `positional` | właściwość z parametru pozycyjnego rekordu |
| `in-cycle` | element należy do cyklu zależności |
| `unused` | kandydat na martwy kod |
| `hotspot` | jeden z najważniejszych hotspotów |
| `singleton`, `scoped`, `transient` | czas życia typu w kontenerze DI (z rejestracji albo z aktywacji przez framework) |
| `di-issue` | typ ma problem z DI: captive dependency albo brakującą rejestrację |

### Metryki

| Metryka | Gdzie | Opis |
|---|---|---|
| `loc` | typ, składowa, namespace, projekt | linie deklaracji (dla kontenerów: suma typów najwyższego poziomu) |
| `complexity` | składowa, typ, namespace, projekt | złożoność cyklomatyczna (dla typu: suma, czyli WMC) |
| `maxComplexity` | typ | najbardziej złożona składowa |
| `members`, `methods`, `constructors`, `properties`, `fields`, `events`, `enumMembers`, `typeParameters` | typ | liczniki |
| `parameters` | metoda | liczba parametrów |
| `fanIn`, `fanOut` | składowa | liczba różnych metod wołających / wołanych |
| `ca`, `ce` | typ, namespace, projekt | afferent / efferent coupling (tylko wewnątrz analizowanego kodu) |
| `instability` | typ, namespace, projekt | `ce / (ca + ce)` |
| `abstractness`, `distance` | namespace, projekt | udział typów abstrakcyjnych, odległość od main sequence `|A + I − 1|` |
| `dit`, `noc` | klasa | głębokość dziedziczenia, liczba bezpośrednich podklas |
| `types`, `files`, `lines` | namespace / projekt | liczba typów, plików, linii |
| `commits`, `churn`, `authors`, `ageDays` | typ | historia gita plików typu (`commits` liczy każdy commit raz, także gdy zmienia kilka plików typu częściowego; `churn` to suma linii) |
| `hotspot` | typ | `sqrt(complexity/max · commits/max)` w zakresie 0..1 |

## Krawędź (`Edge`)

| Pole | Opis |
|---|---|
| `source` | id węzła źródłowego, czyli tego, który zależy |
| `target` | id węzła docelowego, czyli tego, od którego zależy źródło |
| `kind` | rodzaj relacji |
| `weight` | liczba wystąpień w kodzie (np. liczba miejsc wywołania) |
| `line` | tylko `calls` i `instantiates`: linia pierwszego wystąpienia w pliku metody źródłowej. Daje kolejność wywołań (widok Flow, diagram sekwencji) |

Krawędzie są zapisywane na najdokładniejszym możliwym poziomie: `calls` łączy metody, a `injects`
łączy typ z typem. Aby otrzymać graf zależności typów, wystarczy podmienić każdą składową na jej
`parent` i zsumować wagi (tak robią viewer, DGML i opcja `--types-only`).

| `kind` | Źródło → cel | Skąd |
|---|---|---|
| `projectReference` | projekt → projekt | `<ProjectReference>` |
| `packageReference` | projekt → paczka | `<PackageReference>` |
| `inherits` | typ → typ | klasa bazowa, interfejs bazowy interfejsu |
| `implements` | typ → interfejs; składowa → składowa interfejsu | lista bazowa, `FindImplementationForInterfaceMember` |
| `overrides` | składowa → składowa bazowa | `override` |
| `calls` | składowa → metoda | wywołania, grupy metod (`list.Select(Map)`), metody rozszerzające |
| `instantiates` | składowa → typ | `new T(...)`, `new(...)` |
| `throws` | składowa → typ | `throw new T(...)` |
| `catches` | składowa → typ | `catch (T)` |
| `accesses` | składowa → pole/właściwość/zdarzenie | odczyt i zapis |
| `subscribes` | składowa → zdarzenie | `x.Event += handler` / `-=` |
| `uses` | składowa/typ → typ | każda inna referencja do typu (statyczne wywołania, `typeof`, `is`, argumenty generyczne wstrzykiwanych typów) |
| `holds` | pole/właściwość → typ | typ pola, właściwości, zdarzenia (z argumentami generycznymi: `List<Order>` → `Order`) |
| `returns` | metoda → typ | typ zwracany |
| `accepts` | metoda → typ | typy parametrów |
| `injects` | typ → typ | parametry konstruktora (także primary constructors), czyli zależności DI |
| `extends` | metoda/typ → typ | `this T` w metodach rozszerzających, bloki `extension(T)` z C# 14 |
| `decoratedWith` | element → klasa atrybutu | `[Attr]` |
| `changesWith` | typ → typ | historia gita: pliki obu typów zmieniały się w tych samych commitach (patrz `analysis.changeCoupling`) |
| `imports` | plik → plik | języki z modułami (TypeScript): `import` innego pliku, także `require()` |

W innych językach dziedziczenie klas to też `inherits` (np. `class A extends B` w TypeScripcie); `extends` zostaje
dla metod rozszerzających C#. Języki mogą dodawać własne rodzaje krawędzi (camelCase).

`changesWith` (i `contains`) **nie są zależnościami w kodzie**: nie wchodzą do metryk coupling, cykli ani warstw.
Waga to liczba wspólnych commitów.

Typy zewnętrzne pojawiają się w krawędziach tylko z opcją `--external`. Odwołania do składowych zewnętrznych są wtedy podnoszone do ich typu
(np. `calls` → `T:System.Net.Http.HttpClient`).

## `analysis`

```json
{
  "cycles": [{ "level": "type", "nodes": ["T:A", "T:B"] }],
  "hotspots": [{ "id": "T:Shop.Domain.Orders.Order", "score": 0.82 }],
  "mostComplex": [{ "id": "...", "score": 16 }],
  "mostDepended": [{ "id": "...", "score": 13 }],
  "unusedCandidates": ["M:Shop.Application.Orders.OrderQueries.LegacyFormat(Shop.Domain.Orders.Order)"],
  "layers": [{ "level": "namespace", "layers": [["namespace:Shop.Domain/Shop.Domain.Common"], ["..."]], "upward": [...] }],
  "changeCoupling": [{ "source": "T:A", "target": "T:B", "sharedCommits": 7, "strength": 0.78, "hidden": true }],
  "di": { "registrations": [...], "dependencies": [...], "issues": [...] },
  "diagnostics": [{ "rule": "sync-over-async", "source": "codemap", "severity": "warning", "category": "async", "message": "...", "location": { "file": "src/A.cs", "line": 12, "endLine": 12 }, "column": 25, "node": "M:App.A.Run" }],
  "warnings": ["Could not read ..."]
}
```

`cycles` to silnie spójne składowe (algorytm Tarjana) grafu zależności na poziomach `type`, `namespace` i `project`.

### `layers`

Warstwy architektury wyliczone z grafu zależności na poziomach `project` i `namespace` (wszystkie rodzaje
krawędzi oprócz `contains`, `changesWith` i `packageReference`):

1. silnie spójne składowe w porządku topologicznym, a w każdym cyklu kolejność z heurystyki
   Eadesa–Lina–Smytha (przybliżony minimalny *feedback arc set*, ważony liczbą wystąpień);
2. numer warstwy = najdłuższa ścieżka w dół (warstwa 0 to fundament, od niczego nie zależy);
3. każdy węzeł jest podnoszony tuż pod najniższego użytkownika, więc warstwy są zwarte.

| Pole | Opis |
|---|---|
| `level` | `project` albo `namespace` |
| `layers` | id węzłów w kolejnych warstwach, od dołu (indeks 0) do góry |
| `upward` | krawędzie (`source`, `target`, `kind: "upward"`, `weight`), które nie wskazują w dół: zależność od elementu z tej samej albo wyższej warstwy. Usunięcie ich likwiduje wszystkie cykle, więc to najlepsze kandydatki do refaktoryzacji |

### `changeCoupling`

Typy, których pliki zmieniają się w tych samych commitach (tylko gdy jest historia gita). Plik należy
do największego typu najwyższego poziomu, który w nim leży. Commity z ponad 40 plikami są pomijane
(masowe zmiany nazw, formatowanie).

| Pole | Opis |
|---|---|
| `source`, `target` | id typów (para nieuporządkowana) |
| `sharedCommits` | liczba wspólnych commitów (co najmniej 2, a od 30 commitów w historii: 3) |
| `strength` | `sharedCommits / średnia liczba commitów obu typów`, od 0.3 do 1 |
| `hidden` | `true`, gdy między typami nie ma żadnej zależności w kodzie (w żadną stronę): ukryte powiązanie |

Dla każdej pary jest też krawędź `changesWith`.

### `di`

Pojawia się, gdy w kodzie są rejestracje kontenera DI: `Microsoft.Extensions.DependencyInjection` w C#,
NestJS albo Angular w TypeScripcie (pole `framework`; bez niego to kontener .NET). Każdy kontener ma swoje reguły.

`registrations`: każde wywołanie rejestrujące.

| Pole | Opis |
|---|---|
| `service` | id typu usługi; dla typów frameworka pełna nazwa i `external: true`; typ, którego kompilator nie rozwiązał (pakiet nieprzywrócony), ma nazwę jak w kodzie (`IMediator`, `IRequestHandler<>`) |
| `typeArguments` | argumenty typu zamkniętej usługi generycznej (`["Shop.Kind"]` dla `ILookup<Kind>`); brak dla otwartej (`typeof(ILookup<>)`) i niegenerycznej |
| `implementation` | id implementacji; dla `forward` usługa, do której prowadzi (brak dla fabryk, których nie da się prześledzić) |
| `lifetime` | `singleton`, `scoped`, `transient` (NestJS: `Scope.DEFAULT` / `REQUEST` / `TRANSIENT`; Angular: `providedIn: 'root'` i `NgModule` → singleton, providery komponentu → scoped, komponenty → transient; FastAPI: `Depends` → scoped, z `use_cache=False` → transient, provider z `@lru_cache` i obiekt modułu → singleton) |
| `effective` | czas życia, który kontener w końcu nadaje, gdy różni się od zadeklarowanego (NestJS: zasięg żądania przechodzi na zależnych) |
| `kind` | `type` (`AddScoped<I, T>()`, `typeof`, `useClass`), `instance` (`AddSingleton(obj)`, `useValue`), `factory` (lambda, `useFactory`), `forward` (`sp => sp.GetRequiredService<T>()`, `useExisting`), `hosted` (`AddHostedService`), `dbcontext` (`AddDbContext`, `Add…DbContext` z Aspire), `httpclient` (typowany `AddHttpClient<T>`), `controller` (kontrolery NestJS, endpointy FastAPI), `component` (komponenty, dyrektywy i pipe’y Angulara). W FastAPI funkcje-providery to `factory`, które kontener sam wywołuje z ich zależnościami, a klasy (`Depends()`) to `type` |
| `framework` | `nest`, `angular`, `fastapi`… (brak: .NET) |
| `key` | klucz dla `AddKeyed*`: napis jak w kodzie, wartość enuma jako `Typ.Wartość`, inne stałe jako wartość |
| `registeredIn`, `location` | metoda i miejsce w kodzie, które rejestruje usługę (`location.line` to linia nazwy metody, także w łańcuchu wywołań) |

Rozpoznawane są też `TryAdd*`, `AddKeyed*` i deskryptory `ServiceDescriptor.Singleton/Scoped/Transient` (także `Keyed*`), np. w `services.TryAdd(...)`.
Argumenty są rozpoznawane po nazwach parametrów (także nazwane argumenty), np. `AddSingleton(typeof(IClock), new SystemClock())` to `instance`,
a `AddDbContext<T>(…, ServiceLifetime.Transient)` daje `transient`.
Fabryka bez argumentów typu rejestruje to, co zwraca lambda: typ wyrażenia, a w bloku typ zwracanej wartości (także przez zmienną lokalną);
rzutowanie w przekierowaniu, `sp => (Custom)sp.GetRequiredService<Base>()`, rejestruje `Custom` jako `forward` do `Base`.
Jak w kontenerze, wygrywa ostatnia rejestracja, a `IEnumerable<T>` dostaje wszystkie. Żądanie zamkniętego typu generycznego (`ILookup<Kind>`)
dostaje rejestracje z tymi samymi argumentami, a gdy ich nie ma, otwarte (`typeof(ILookup<>)`); `IEnumerable<ILookup<Kind>>` dostaje jedne i drugie. Rejestracje są w kolejności wykonania:
gdy metoda rejestrująca (np. `AddServiceDefaults()`) ma dokładnie jedno wywołanie, liczy się miejsce tego wywołania, także w innym pliku.
`TryAdd*` usługi (z tym samym kluczem), która jest już zarejestrowana, nie działa w kontenerze i nie ma jej na liście.

`dependencies`: parametry konstruktora (najszerszego publicznego) każdego typu, który buduje kontener,
oraz typów aktywowanych przez framework (kontrolery i huby jako `transient`, middleware konwencyjne jako `singleton`).

| Pole | Opis |
|---|---|
| `consumer`, `consumerLifetime` | typ z konstruktorem i jego czas życia |
| `service` | żądana usługa (id albo pełna nazwa przy `external: true`) |
| `typeArguments` | argumenty typu zamkniętej usługi generycznej, jak w rejestracjach |
| `many` | `IEnumerable<T>`: wstrzykiwane są wszystkie rejestracje |
| `optional` | parametr z wartością domyślną |
| `key` | `[FromKeyedServices(key)]`: pasują tylko rejestracje z tym kluczem; parametr bez klucza nie dostaje rejestracji z kluczem |
| `implementations` | co kontener faktycznie wstrzyknie (pusta lista: nic nie jest zarejestrowane) |
| `lifetime` | czas życia wstrzykiwanej usługi |
| `framework` | kontener (brak: .NET); w surowym grafie wtyczki może go pominąć, wtedy decyduje rejestracja konsumenta |

W Pythonie (FastAPI) zależności to parametry endpointów i providerów: `Depends(x)`, `Security(x)`, `Annotated[T, Depends(x)]` (także przez alias), `Depends()` klasy z adnotacji
oraz `dependencies=[…]` trasy, routera i `include_router`.

W TypeScripcie zależności to parametry konstruktora (typ albo token z `@Inject(TOKEN)`, `@InjectRepository(E)` → `Repository<E>`,
`@Optional`), właściwości z `@Inject` i wywołania `inject(X)` w Angularze.

`issues`: problemy, błędy najpierw.

| `kind` | `severity` | Znaczenie |
|---|---|---|
| `captive` | `error` | singleton zależy od usługi scoped: jedna instancja jest współdzielona przez wszystkie żądania i żyje dłużej niż jej scope |
| `captive-transient` | `warning` | singleton trzyma usługę transient, która przez to też staje się singletonem |
| `unregistered` | `warning` | konstruktor potrzebuje usługi z analizowanego kodu, której nikt nie rejestruje |
| `interface-injection` | `warning` | NestJS: parametr typu interfejsu bez tokenu; interfejsów nie ma w czasie działania, potrzebny `@Inject(TOKEN)` |
| `scope-bubbling` | `info` | NestJS: usługa zależy od usługi o zasięgu żądania, więc sama też go dostaje (nowa instancja na każde żądanie); to zamierzone, ale kosztuje |
| `unreachable` | `error` | Angular: usługa z `providedIn: 'root'` potrzebuje usługi, którą dostarczają tylko komponenty (`NullInjectorError`) |

Każdy problem ma też `consumer`, `service` i czytelny `message`. Kolejność: błędy, ostrzeżenia, uwagi.

### `diagnostics`

Problemy w treści funkcji. Jest tylko wtedy, gdy analiza sprawdza kod (`codemap --checks`; `codemap mcp` robi to domyślnie). Kolejność: plik, linia, kolumna, reguła;
najwyżej 300 wyników jednej reguły w projekcie. Kod testów i wygenerowany nie jest sprawdzany.

| Pole | Opis |
|---|---|
| `rule` | kod kompilatora (`CS0162`, `TS2367`) albo reguła CodeMap (`empty-catch`, `floating-promise`…) |
| `source` | `compiler` albo `codemap` |
| `severity` | `error`, `warning`, `info` |
| `category` | `correctness`, `async`, `exceptions`, `resources`, `concurrency`, `nullability`, `dead-code` |
| `message` | co jest nie tak i jak to poprawić |
| `location`, `column` | plik (względem `root`), linie i kolumna (od 1) |
| `node` | najgłębszy węzeł, którego deklaracja obejmuje tę linię (składowa, a gdy jej nie ma: typ albo plik); wtyczka może go podać sama |

Ostrzeżenia kompilatora C# z listy, która nie myli się bez przywróconych pakietów: CS0162, CS4014, CS0168, CS0219, CS1717, CS1718,
CS0665, CS0642, CS0252, CS0253, CS0659, CS0661, CS0108, CS0114, a ostrzeżenia o null (CS8600–CS8604) tylko w projektach z włączonym `<Nullable>`.
`NoWarn` projektu jest respektowane; ostrzeżenia zależne od typów (CS4014, CS0252/3, CS86xx) są pomijane w składowych z nierozwiązanymi typami.
Reguły CodeMap dla C#: `empty-catch`, `swallowed-exception`, `rethrow-loses-stack`, `throw-in-finally`, `async-void` (poza obsługą zdarzeń),
`sync-over-async` (`.Result`, `.Wait()`, `.GetAwaiter().GetResult()`, poza `Main`), `lock-on-this`, `float-equality`, `recursive-property`,
`disposable-not-disposed`.

TypeScript: kody 2367, 2801, 2774, 2454, 6133 (z `noUnusedLocals` / `noUnusedParameters`), 18047, 18048, 2531, 2532 (z `strictNullChecks`);
w pliku z nierozwiązanymi importami tylko 2367, 2801 i 2774. Reguły CodeMap: `empty-catch`, `swallowed-exception`, `floating-promise`,
`misused-promise-condition`, `foreach-async`, `async-promise-executor`, `unreachable-code`, `self-assignment`, `self-comparison`,
`duplicate-case`, `constant-condition`, `loose-equality` (poza `== null` i porównaniami dwóch napisów, liczb czy wartości logicznych).
Reguły oparte na typach pomijają `any` i typy, których kompilator nie rozwiązał.

## Przykładowe zapytania

Python, czyli kto bezpośrednio używa interfejsu `IOrderRepository`:

```python
import json
g = json.load(open("Shop.codemap.json"))
parent = {n["id"]: n.get("parent") for n in g["nodes"]}
users = {parent.get(e["source"], e["source"]) for e in g["edges"]
         if e["target"].startswith("M:Shop.Domain.Orders.IOrderRepository") or e["target"] == "T:Shop.Domain.Orders.IOrderRepository"}
print(sorted(users))
```

Neo4j (po imporcie pliku `.cypher`):

```cypher
// łańcuch wywołań od kontrolera do repozytorium
MATCH p = (:Class {name: 'OrdersController'})-[:CONTAINS]->(:Method)-[:CALLS*1..5]->(m:Method)<-[:CONTAINS]-(:Interface {name: 'IOrderRepository'})
RETURN p LIMIT 25;

// najbardziej "centralne" typy
MATCH (t:Code) WHERE t.ca IS NOT NULL RETURN t.fullName, t.ca, t.ce ORDER BY t.ca DESC LIMIT 20;
```
