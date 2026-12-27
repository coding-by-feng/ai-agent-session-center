// RulesTests/main.swift — ShellRules.swift checked on a Mac without Xcode (no XCTest needed).
// Mirrors android/app/src/test/.../ShellRulesTest.kt case for case. Run:
//   swiftc -o /tmp/aasc-rules ios/App/App/ShellRules.swift ios/App/App/LockRules.swift ios/App/App/LiveActivityCard.swift ios/App/App/LiveActivityRules.swift ios/App/App/FileSaveRules.swift ios/App/App/AuthSessionRules.swift ios/App/App/DictationRules.swift ios/App/App/CallLayerRules.swift ios/RulesTests/main.swift && /tmp/aasc-rules
import Foundation

var failures = 0
var checks = 0
func expect(_ ok: Bool, _ what: String, line: Int = #line) {
    checks += 1
    if !ok { failures += 1; print("FAIL line \(line): \(what)") }
}

let shell = "https://localhost"

// onlyTheBundledShellPageIsTheShell
expect(ShellRules.isShellPage("https://localhost/", shell), "shell root")
expect(ShellRules.isShellPage("https://localhost/?reauth=1&back=%2Fqueue", shell), "shell with query")
expect(!ShellRules.isShellPage("http://100.101.102.103:3333/", shell), "a Mac page")
expect(!ShellRules.isShellPage("http://localhost/", shell), "http localhost")
expect(!ShellRules.isShellPage("https://localhost:8443/", shell), "other port")
expect(!ShellRules.isShellPage("https://localhost.evil.example/", shell), "lookalike host")
expect(!ShellRules.isShellPage("https://mac-kason.aasc.work/", shell), "aasc.work")
expect(!ShellRules.isShellPage(nil, shell), "nil")
expect(!ShellRules.isShellPage("about:blank", shell), "about:blank")

// iOS: the bundled shell is capacitor://localhost (no port)
let iosShell = "capacitor://localhost"
expect(ShellRules.isShellPage("capacitor://localhost/", iosShell), "ios shell root")
expect(ShellRules.isShellPage("capacitor://localhost/?reauth=1", iosShell), "ios shell with query")
expect(!ShellRules.isShellPage("capacitor://evil.example/", iosShell), "other capacitor host")
expect(!ShellRules.isShellPage("http://localhost/", iosShell), "http localhost is not the ios shell")
expect(!ShellRules.isShellPage("http://100.101.102.103:3333/", iosShell), "a Mac page is not the ios shell")

// acceptsOnlyPairedStyleMacOrigins
expect(ShellRules.macOrigin("http://100.101.102.103:3333") == "http://100.101.102.103:3333", "tailnet")
expect(ShellRules.macOrigin("http://192.168.1.20:3333/") == "http://192.168.1.20:3333", "lan with slash")
expect(ShellRules.macOrigin("http://8.8.8.8:3333") == nil, "public ip")
expect(ShellRules.macOrigin("https://192.168.1.20:3333") == "https://192.168.1.20:3333", "https: a pinned home network (Nov 28 2026)")
expect(ShellRules.macOrigin("ftp://192.168.1.20:3333") == nil, "another scheme")
expect(ShellRules.macOrigin("https://example.com:3333") == nil, "https hostname")
expect(ShellRules.macOrigin("http://100.101.102.103") == nil, "no port")
expect(ShellRules.macOrigin("http://100.200.1.1:3333") == nil, "outside tailnet range")
expect(ShellRules.macOrigin("http://user@192.168.1.20:3333") == nil, "user info")
expect(ShellRules.macOrigin("http://192.168.1.20:3333/api") == nil, "path")
expect(ShellRules.macOrigin("http://192.168.1.20:3333/?x=1") == nil, "query")
expect(ShellRules.macOrigin("http://example.com:3333") == nil, "hostname")
expect(ShellRules.macOrigin(nil) == nil, "nil")

// macOriginRefusesLeadingZeroOctets
expect(ShellRules.macOrigin("http://010.1.1.1:3333") == nil, "010 is octal 8")
expect(ShellRules.macOrigin("http://100.064.001.001:3333") == nil, "padded tailnet octets")
expect(ShellRules.macOrigin("http://192.168.001.010:3333") == nil, "padded lan octets")
expect(ShellRules.macOrigin("http://10.0.0.08:3333") == nil, "08")
expect(ShellRules.macOrigin("http://00.0.0.0:3333") == nil, "00.0.0.0")
// iOS only: java.net.URI refuses this host, so ShellRulesTest.kt cannot mirror it (URLComponents percent-decodes it to 010.1.1.1).
expect(ShellRules.macOrigin("http://%30%31%30.1.1.1:3333") == nil, "percent-encoded 010 (iOS only)")

// pairableHostsAreCanonical
expect(!ShellRules.isPairableHost("010.1.1.1"), "010.1.1.1")
expect(!ShellRules.isPairableHost("100.064.001.001"), "100.064.001.001")
expect(!ShellRules.isPairableHost("100.64.01.1"), "100.64.01.1")
expect(!ShellRules.isPairableHost("100.64.1.256"), "octet over 255")
expect(!ShellRules.isPairableHost("100.64.1"), "three octets")
expect(ShellRules.isPairableHost("10.0.0.1"), "10/8")
expect(ShellRules.isPairableHost("172.16.0.1"), "172.16/12")
expect(ShellRules.isPairableHost("192.168.7.231"), "192.168/16")
expect(ShellRules.isPairableHost("169.254.1.1"), "link-local")
expect(ShellRules.isPairableHost("100.64.0.0"), "tailnet low edge, single zeros")
expect(ShellRules.isPairableHost("100.127.255.255"), "tailnet high edge")
expect(ShellRules.isPairableHost("100.101.102.103"), "tailnet")

// pairableHostsAreAsciiDigitsOnly
expect(!ShellRules.isPairableHost("\u{FF11}\u{FF10}.0.0.1"), "fullwidth 10")
expect(!ShellRules.isPairableHost("10.0.0.\u{FF11}"), "fullwidth last octet")
expect(!ShellRules.isPairableHost("\u{0661}\u{0660}.0.0.1"), "arabic-indic 10")
expect(!ShellRules.isPairableHost("192.168.\u{0661}.\u{0662}"), "arabic-indic octets")

// originsCompareWithDefaultPortsWrittenOut
expect(ShellRules.originOf("http://192.168.1.20:3333/queue?x=1") == "http://192.168.1.20:3333", "explicit port")
expect(ShellRules.originOf("https://AASC.work/pair") == "https://aasc.work:443", "default https port, lowercased")
expect(ShellRules.originOf("javascript:alert(1)") == nil, "javascript:")

// sessionTokensCantCarryCookieAttributes
expect(ShellRules.isSessionToken("abc.DEF_123-~+/="), "token charset")
expect(!ShellRules.isSessionToken("abc; Domain=evil.example"), "attribute injection")
expect(!ShellRules.isSessionToken("abc def"), "space")
expect(!ShellRules.isSessionToken(""), "empty")
expect(!ShellRules.isSessionToken(nil), "nil")

// vaultKeysAreSimpleNames
expect(ShellRules.isVaultKey("mac.6f1c2a10-0000-4000-8000-000000000001"), "mac key")
expect(!ShellRules.isVaultKey("../x"), "path")
expect(!ShellRules.isVaultKey(""), "empty")
expect(!ShellRules.isVaultKey(String(repeating: "a", count: 129)), "too long")

// LockRules (mirrors LockRulesTest in ExtrasRulesTest.kt, with the iOS shell origin)
let on5 = #"{"enabled":true,"relockAfterMinutes":5}"#
let mac = "http://100.101.102.103:3333/queue?session=abc"
expect(LockRules.settings(on5) == LockSettings(enabled: true, minutes: 5), "settings on/5")
expect(LockRules.settings(#"{"enabled":true,"relockAfterMinutes":7}"#) == LockSettings(enabled: true, minutes: 5), "odd minutes -> 5")
expect(LockRules.settings(#"{"enabled":"yes"}"#) == LockSettings(enabled: false, minutes: 5), "non-bool enabled -> off")
expect(LockRules.settings("garbage") == LockSettings(enabled: false, minutes: 5), "garbage -> off")
expect(LockRules.settings(nil) == LockSettings(enabled: false, minutes: 5), "nil -> off")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: mac, pausedAt: 1_000, now: 1_000 + 6 * 60_000)
       == "capacitor://localhost/?resume=1&away=1000&back=%2Fqueue%3Fsession%3Dabc", "after grace -> shell with path")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: mac, pausedAt: 1_000, now: 1_000 + 60_000) == nil, "within grace")
expect(LockRules.resumeUrl(#"{"enabled":false}"#, shell: iosShell, current: mac, pausedAt: 1_000, now: 10_000_000) == nil, "lock off")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: "capacitor://localhost/?x=1", pausedAt: 1_000, now: 10_000_000) == nil, "shell decides itself")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: "https://evil.example/", pausedAt: 1_000, now: 10_000_000) == nil, "not a Mac page")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: mac, pausedAt: 0, now: 10_000_000) == nil, "never paused")
expect(LockRules.resumeUrl(on5, shell: iosShell, current: mac, pausedAt: 10_000, now: 5_000) != nil, "clock moved back")
expect(LockRules.resumeUrl(#"{"enabled":true,"relockAfterMinutes":0}"#, shell: iosShell, current: mac, pausedAt: 1_000, now: 1_001) != nil, "every time")

// PromptRules
expect(PromptRules.title("Unlock to open Fix the build") == "Unlock to open Fix the build", "plain title kept")
expect(PromptRules.title("  ") == "Unlock AASC", "blank -> default")
expect(PromptRules.title(nil) == "Unlock AASC", "nil -> default")
expect(PromptRules.title("a\u{0007}b\nc") == "abc", "control characters dropped")
expect(PromptRules.title(String(repeating: "x", count: 80)).count == 60, "at most 60")

// LiveActivityRules: the card is drawn only for a saved Mac's origin, under its saved name, clamped
let savedMacs = """
[{"id":"m1","name":"kason-mac","port":3333,"lan":"192.168.4.20","tailnet":"100.101.102.103","lanAllowed":true},
 {"id":"m2","name":"studio","port":4444,"lan":"192.168.4.30","tailnet":null,"lanAllowed":false}]
"""
expect(LiveActivityRules.macName(origin: "http://192.168.4.20:3333", savedMacs: savedMacs) == "kason-mac", "LAN origin")
expect(LiveActivityRules.macName(origin: "http://100.101.102.103:3333", savedMacs: savedMacs) == "kason-mac", "tailnet origin")
expect(LiveActivityRules.macName(origin: "http://192.168.4.20:3334", savedMacs: savedMacs) == nil, "other port")
expect(LiveActivityRules.macName(origin: "http://192.168.4.30:4444", savedMacs: savedMacs) == nil, "LAN not allowed")
expect(LiveActivityRules.macName(origin: "http://192.168.4.99:3333", savedMacs: savedMacs) == nil, "unknown host")
expect(LiveActivityRules.macName(origin: "capacitor://localhost", savedMacs: savedMacs) == nil, "the shell")
expect(LiveActivityRules.macName(origin: "https://evil.example", savedMacs: savedMacs) == nil, "a web page")
expect(LiveActivityRules.macName(origin: "http://192.168.4.20:3333", savedMacs: nil) == nil, "nothing saved")
expect(LiveActivityRules.macName(origin: "http://192.168.4.20:3333", savedMacs: "{oops") == nil, "bad JSON")

let goodCard: [String: Any] = [
    "v": 1, "headline": "working", "more": 2, "needs": 0, "working": 1,
    "rows": [["mark": "working", "title": "Fix\nthe build"], ["mark": "bogus", "title": "x"], ["mark": "done", "title": "  "],
             ["mark": "done", "title": String(repeating: "y", count: 90)]],
]
let parsedCard = LiveActivityRules.card(goodCard, mac: "kason-mac")
expect(parsedCard?.rows.count == 2, "bad mark and blank title dropped")
expect(parsedCard?.rows.first?.title == "Fix the build", "control characters flattened")
expect(parsedCard?.rows.last?.title.count == 60, "title clipped to 60")
expect(parsedCard?.mac == "kason-mac" && parsedCard?.headline == "working" && parsedCard?.more == 2, "fields kept")
let manyRows: [String: Any] = ["v": 1, "headline": "finished", "more": 0,
                               "rows": (1...8).map { ["mark": "done", "title": "s\($0)"] }]
expect(LiveActivityRules.card(manyRows, mac: "m")?.rows.count == 6, "at most 6 rows (the lead plus five)")
expect(LiveActivityRules.card(manyRows, mac: "m")?.more == 2, "extra rows counted in more")
expect(LiveActivityRules.card(["v": 2, "headline": "working"], mac: "m") == nil, "other version")
expect(LiveActivityRules.card(["v": 1, "headline": "party"], mac: "m") == nil, "unknown headline")
expect(LiveActivityRules.card("nope", mac: "m") == nil, "not an object")
expect(LiveActivityRules.card(["v": 1, "headline": "needs", "needs": -5, "working": 5000], mac: "m").map { [$0.needs, $0.working] } == [0, 999], "counts clamped")

// The timer's start time and the lead row's preview line
let clock = Date(timeIntervalSince1970: 1_800_000_000)
let clockMs = 1_800_000_000_000.0
let timedCard: [String: Any] = [
    "v": 1, "headline": "working", "working": 1,
    "rows": [["mark": "working", "title": "lead", "startedAt": clockMs - 100_000, "detail": "Reading\nthe map " + String(repeating: "z", count: 120)],
             ["mark": "needs", "title": "asks", "startedAt": clockMs - 5_000, "detail": "not the lead"],
             ["mark": "done", "title": "done", "startedAt": clockMs - 5_000]],
]
let timed = LiveActivityRules.card(timedCard, mac: "m", now: clock)
expect(timed?.rows[0].startedAt == clock.addingTimeInterval(-100), "lead start time kept")
expect(timed?.rows[0].detail?.hasPrefix("Reading the map z") == true, "preview flattened")
expect(timed?.rows[0].detail?.count == 80, "preview clipped to 80")
expect(timed?.rows[1].startedAt == clock.addingTimeInterval(-5) && timed?.rows[1].detail == nil, "preview on the lead row only")
expect(timed?.rows[2].startedAt == nil, "done rows have no timer")
func startOf(_ raw: Any) -> Date? {
    LiveActivityRules.card(["v": 1, "headline": "working", "rows": [["mark": "working", "title": "t", "startedAt": raw]]],
                           mac: "m", now: clock)?.rows.first?.startedAt
}
expect(startOf(clockMs + 60_000) == clock, "a fast Mac clock never counts negative")
expect(startOf(clockMs - 25 * 3_600_000) == nil, "over a day old: no timer")
expect(startOf("123") == nil && startOf(true) == nil && startOf(-5) == nil, "not a time: no timer")
expect(startOf(Int(clockMs) - 1_000) == clock.addingTimeInterval(-1), "an integer ms value works")

// Idle sessions: a done row flagged idle becomes the idle mark; every live session idle makes the headline idle
let idleRows: [[String: Any]] = [["mark": "done", "title": "a", "idle": true], ["mark": "done", "title": "b"],
                                 ["mark": "working", "title": "c", "idle": true]]
let someIdle = LiveActivityRules.card(["v": 1, "headline": "finished", "idle": 1, "rows": idleRows], mac: "m")
expect(someIdle?.rows.map(\.mark) == ["idle", "done", "working"], "idle flag only turns a done row idle")
expect(someIdle?.headline == "finished", "not every session idle: still finished")
let allIdle = LiveActivityRules.card(["v": 1, "headline": "finished", "idle": 3, "more": 1,
                                      "rows": [["mark": "done", "title": "a", "idle": true], ["mark": "done", "title": "b", "idle": true]]],
                                     mac: "m")
expect(allIdle?.headline == "idle" && allIdle?.rows.map(\.mark) == ["idle", "idle"], "every live session idle: headline idle")
expect(LiveActivityRules.card(["v": 1, "headline": "finished", "idle": 3, "rows": [["mark": "done", "title": "a"]]], mac: "m")?.headline == "finished",
       "idle count covers the card but no row is flagged: finished")
expect(LiveActivityRules.card(["v": 1, "headline": "working", "idle": 9, "working": 1, "rows": [["mark": "working", "title": "w"]]], mac: "m")?.headline == "working",
       "only a finished card turns idle")
expect(LiveActivityRules.card(["v": 1, "headline": "finished", "idle": 1,
                                "rows": [["mark": "done", "title": "a", "idle": true], ["mark": "done", "title": "\u{1B}"]]], mac: "m")?.headline == "finished",
       "a finished row dropped here (blank title) still counts against all-idle")
expect(LiveActivityRules.card(["v": 1, "headline": "idle", "rows": [["mark": "idle", "title": "x"]]], mac: "m") == nil,
       "the Mac never posts idle as a headline")
expect(LiveActivityRules.card(["v": 1, "headline": "finished", "rows": [["mark": "idle", "title": "x"]]], mac: "m")?.rows.isEmpty == true,
       "nor as a mark")
expect(LiveActivityRules.card(["v": 1, "headline": "finished", "rows": [["mark": "done", "title": "x", "idle": "yes"]]], mac: "m")?.rows.first?.mark == "done",
       "a non-boolean idle flag is ignored")

// A "proceed" owed (Nov 8 2026): a done row flagged proceed becomes the proceed mark and keeps its timer
let askedAt = Date().timeIntervalSince1970 * 1000 - 60_000
let proceedCard = LiveActivityRules.card(["v": 1, "headline": "needs", "needs": 1, "rows": [
    ["mark": "done", "title": "p", "proceed": true, "startedAt": askedAt], ["mark": "done", "title": "d", "startedAt": askedAt],
    ["mark": "done", "title": "both", "proceed": true, "idle": true]]], mac: "m")
expect(proceedCard?.rows.map(\.mark) == ["proceed", "done", "proceed"], "proceed flag turns a done row proceed, and beats idle")
expect(proceedCard?.rows.first?.startedAt != nil, "a proceed row keeps when it asked")
expect(proceedCard?.rows[1].startedAt == nil, "a plain done row still has no timer")
expect(LiveActivityRules.card(["v": 1, "headline": "working", "rows": [["mark": "working", "title": "w", "proceed": true]]], mac: "m")?.rows.first?.mark == "working",
       "proceed only turns a done row")
expect(LiveActivityRules.card(["v": 1, "headline": "finished", "rows": [["mark": "proceed", "title": "x"]]], mac: "m")?.rows.isEmpty == true,
       "the Mac never posts proceed as a mark")

// A request's kind (Nov 18 2026): a needs row flagged ask approval / input becomes that mark, keeps its timer and preview;
// any other ask value, or a flag on a row that isn't needs, changes nothing; neither is accepted as posted.
let askCard = LiveActivityRules.card(["v": 1, "headline": "needs", "needs": 3, "rows": [
    ["mark": "needs", "title": "a", "ask": "approval", "startedAt": askedAt, "detail": "Bash · npm run deploy"],
    ["mark": "needs", "title": "i", "ask": "input", "startedAt": askedAt],
    ["mark": "needs", "title": "x", "ask": "shell"],
    ["mark": "working", "title": "w", "ask": "approval"]]], mac: "m")
expect(askCard?.rows.map(\.mark) == ["approval", "input", "needs", "working"], "ask turns a needs row approval / input, nothing else")
expect(askCard?.rows.first?.startedAt != nil && askCard?.rows.first?.detail != nil, "an approval row keeps its timer and preview")
expect(askCard?.rows[1].startedAt != nil, "an input row keeps its timer")
expect(LiveActivityRules.card(["v": 1, "headline": "needs", "rows": [["mark": "approval", "title": "x"], ["mark": "input", "title": "y"]]], mac: "m")?.rows.isEmpty == true,
       "approval / input are not accepted as posted marks")

// FileSaveRules: the Download button downloads only the page's own file route, under a clean name (Nov 7 2026)
let macPage = "http://192.168.4.20:3333"
let goodPath = "/api/files/stream?root=%2FUsers%2Fk%2Fp&path=a%2Fv.mp4&download=1"
let saveReq = FileSaveRules.request(["id": "lx2-1", "url": goodPath, "name": "v.mp4"], page: macPage)
expect(saveReq?.url.absoluteString == macPage + goodPath && saveReq?.name == "v.mp4" && saveReq?.id == "lx2-1", "good request")
expect(FileSaveRules.request(["id": "a", "url": "/api/files/stream?root=x&path=y", "name": "v"], page: macPage) == nil, "no download=1")
expect(FileSaveRules.request(["id": "a", "url": "/api/sessions?download=1", "name": "v"], page: macPage) == nil, "another route")
expect(FileSaveRules.request(["id": "a", "url": "//evil.example/api/files/stream?download=1", "name": "v"], page: macPage) == nil, "another host")
expect(FileSaveRules.request(["id": "a", "url": "https://evil.example/api/files/stream?download=1", "name": "v"], page: macPage) == nil, "absolute url")
expect(FileSaveRules.request(["id": "a b", "url": goodPath, "name": "v"], page: macPage) == nil, "bad id")
expect(FileSaveRules.request(["id": "a", "url": goodPath, "name": "..."], page: macPage) == nil, "name of dots")
expect(FileSaveRules.request("nope", page: macPage) == nil, "not an object")
expect(FileSaveRules.fileName("../../etc/passwd") == "_.._etc_passwd", "separators replaced, leading dots dropped")
expect(FileSaveRules.fileName("笔记 1.md") == "笔记 1.md", "unicode kept")
expect(FileSaveRules.fileName("a\nb.txt") == "a_b.txt", "control characters replaced")
let longName = FileSaveRules.fileName(String(repeating: "x", count: 300) + ".mp4")
expect(longName?.utf8.count == FileSaveRules.nameMaxBytes && longName?.hasSuffix(".mp4") == true, "long name keeps its extension")
let longCjk = FileSaveRules.fileName(String(repeating: "笔", count: 100) + ".md")
expect((longCjk?.utf8.count ?? 999) <= FileSaveRules.nameMaxBytes && longCjk?.hasSuffix("笔.md") == true, "a CJK name is cut by bytes, whole characters")
expect(FileSaveRules.postedId(["id": "a-1", "url": "x"]) == "a-1" && FileSaveRules.postedId(["id": "a b"]) == nil, "a refused request is still answered by id")
let script = FileSaveRules.outcomeScript(id: "a", state: "failed", message: "x')); alert(1); ('")
expect(script?.contains("\"message\":\"x')); alert(1); ('\"") == true, "message JSON-encoded inside the detail")

// AuthSessionRules: Google sign-in opens only api.aasc.work and returns only work.aasc.mobile://auth/google (plan 17)
expect(AuthSessionRules.startUrl("https://api.aasc.work/v1/auth/google/start?return=x&challenge=abc")?.host == "api.aasc.work", "backend start page")
expect(AuthSessionRules.startUrl("https://API.aasc.work/v1/x") == nil, "uppercase host (the backend sends it lowercase)")
expect(AuthSessionRules.startUrl("http://api.aasc.work/v1/x") == nil, "http")
expect(AuthSessionRules.startUrl("https://aasc.work/v1/x") == nil, "other host")
expect(AuthSessionRules.startUrl("https://api.aasc.work.evil.example/v1/x") == nil, "lookalike host")
expect(AuthSessionRules.startUrl("https://api.aasc.work@evil.example/v1/x") == nil, "userinfo trick")
expect(AuthSessionRules.startUrl("https://user@api.aasc.work/v1/x") == nil, "userinfo")
expect(AuthSessionRules.startUrl("https://api.aasc.work:8443/v1/x") == nil, "port")
expect(AuthSessionRules.startUrl("https://api.aasc.work") == nil, "no path")
expect(AuthSessionRules.startUrl("https://api.aasc.work/a b") == nil, "space")
expect(AuthSessionRules.startUrl("https://api.aasc.work/" + String(repeating: "a", count: 5000)) == nil, "too long")
expect(AuthSessionRules.startUrl(nil) == nil && AuthSessionRules.startUrl("") == nil, "empty")
expect(AuthSessionRules.startUrl("javascript:alert(1)") == nil, "javascript")
expect(AuthSessionRules.scheme(nil) == "work.aasc.mobile" && AuthSessionRules.scheme("work.aasc.mobile") == "work.aasc.mobile", "own scheme")
expect(AuthSessionRules.scheme("https") == nil && AuthSessionRules.scheme("work.aasc.mobile.evil") == nil, "other scheme")
expect(AuthSessionRules.prefix(nil) == "work.aasc.mobile://auth/google", "default prefix")
expect(AuthSessionRules.prefix("work.aasc.mobile://auth/google?") == "work.aasc.mobile://auth/google?", "narrower prefix")
expect(AuthSessionRules.prefix("work.aasc.mobile://") == nil, "wider prefix")
expect(AuthSessionRules.prefix("https://aasc.work/auth/google") == nil, "android prefix on ios")
expect(AuthSessionRules.prefix("work.aasc.mobile://auth/googlex") == nil, "prefix past the boundary")
let cbPrefix = AuthSessionRules.defaultCallbackPrefix
expect(AuthSessionRules.callbackMatches("work.aasc.mobile://auth/google?code=abc&state=x", prefix: cbPrefix), "callback with code")
expect(AuthSessionRules.callbackMatches("work.aasc.mobile://auth/google", prefix: cbPrefix), "bare callback")
expect(AuthSessionRules.callbackMatches("work.aasc.mobile://auth/google#x", prefix: cbPrefix), "fragment")
expect(!AuthSessionRules.callbackMatches("work.aasc.mobile://auth/googlex?code=a", prefix: cbPrefix), "past the boundary")
expect(!AuthSessionRules.callbackMatches("work.aasc.mobile://pair?code=a", prefix: cbPrefix), "other path")
expect(!AuthSessionRules.callbackMatches("WORK.aasc.mobile://auth/google?code=a", prefix: cbPrefix), "byte-wise")
expect(!AuthSessionRules.callbackMatches(nil, prefix: cbPrefix), "nil callback")
expect(AuthSessionRules.callbackMatches("work.aasc.mobile://auth/google?code=a", prefix: "work.aasc.mobile://auth/google?"), "prefix ending in ?")

// DictationRules: the hold-to-talk mic takes only start / stop / cancel with a clean id (Nov 16 2026)
expect(DictationRules.request(["id": "d1x-9", "action": "start"]) == DictationRequest(id: "d1x-9", action: .start), "start")
expect(DictationRules.request(["id": "d1", "action": "stop"])?.action == .stop, "stop")
expect(DictationRules.request(["id": "d1", "action": "cancel"])?.action == .cancel, "cancel")
expect(DictationRules.request(["id": "d1", "action": "upload"]) == nil, "unknown action")
expect(DictationRules.request(["id": "d1"]) == nil, "no action")
expect(DictationRules.request(["action": "start"]) == nil, "no id")
expect(DictationRules.request(["id": "a b", "action": "start"]) == nil, "id with a space")
expect(DictationRules.request(["id": "x');alert(1);//", "action": "start"]) == nil, "id with script")
expect(DictationRules.request(["id": String(repeating: "a", count: 65), "action": "start"]) == nil, "id too long")
expect(DictationRules.request("start") == nil && DictationRules.request(nil) == nil, "not an object")
expect(DictationRules.postedId(["id": "d1", "action": "upload"]) == "d1", "a refused request still has its id")
expect(DictationRules.postedId(["id": 7]) == nil, "id not a string")
expect(DictationRules.longEnough(0.4) && DictationRules.longEnough(30), "long enough")
expect(!DictationRules.longEnough(0.39) && !DictationRules.longEnough(0) && !DictationRules.longEnough(.nan), "a tap")
expect(DictationRules.fits(1) && DictationRules.fits(DictationRules.maxBytes), "fits")
expect(!DictationRules.fits(0) && !DictationRules.fits(DictationRules.maxBytes + 1), "empty or oversized")
// A recording starts only on a finger just put down: a page's script alone can't turn the microphone on.
expect(DictationRules.touched(lastDown: 100.0, now: 100.05), "the press that asked")
expect(DictationRules.touched(lastDown: 100.0, now: 100.0 + DictationRules.touchGraceSeconds), "at the edge of the grace")
expect(!DictationRules.touched(lastDown: 100.0, now: 102.0), "a touch from two seconds ago")
expect(!DictationRules.touched(lastDown: nil, now: 100.0), "never touched")
expect(!DictationRules.touched(lastDown: 100.0, now: 99.0), "a clock that ran backwards")
expect(!DictationRules.touched(lastDown: .nan, now: 100.0) && !DictationRules.touched(lastDown: 100.0, now: .infinity), "not a time")
let dictScript = DictationRules.outcomeScript(id: "d1", state: "audio", fields: ["audio": "QUJD", "mime": "audio/mp4", "ms": 1500])
expect(dictScript?.hasPrefix("window.dispatchEvent(new CustomEvent('aasc-dictation', { detail: {") == true, "event script")
expect(dictScript?.contains("\"audio\":\"QUJD\"") == true && dictScript?.contains("\"ms\":1500") == true, "fields carried")
expect(dictScript?.contains("\"id\":\"d1\"") == true && dictScript?.contains("\"state\":\"audio\"") == true, "id and state")
let dictHostile = DictationRules.outcomeScript(id: "d1", state: "failed", fields: ["message": "x' }));alert(1);//\u{2028}</script>"])
expect(dictHostile?.contains("alert(1);//\u{2028}") == false, "a message is JSON-encoded, never spliced raw")
expect(DictationRules.outcomeScript(id: "d1", state: "permission", fields: ["granted": true])?.contains("\"granted\":true") == true, "a boolean stays a boolean")
expect(DictationRules.outcomeScript(id: "d1", state: "failed", fields: ["bad": Date()]) == nil, "a field JSON can't hold")

// The floating call bubble (Nov 22 2026): only a short clock or word, never page text.
expect(CallLayerRules.label("3:12") == "3:12" && CallLayerRules.label("Paused") == "Paused", "clock and word")
expect(CallLayerRules.label("125:07") == "125:07", "a long call")
expect(CallLayerRules.label(nil) == "Call" && CallLayerRules.label("  ") == "Call", "missing")
expect(CallLayerRules.label("<b>hi</b>") == "Call" && CallLayerRules.label("a\nb") == "Call", "markup or a line break")
expect(CallLayerRules.label(String(repeating: "1", count: 13)) == "Call", "too long")
expect(CallLayerRules.state("paused") == .paused && CallLayerRules.state("muted") == .muted, "states")
expect(CallLayerRules.state("live") == .live && CallLayerRules.state(nil) == .live && CallLayerRules.state("x") == .live, "anything else is live")

// Home-network TLS pinning (Nov 28 2026) = PinRulesTest.kt.
let fp = String(repeating: "a1", count: 32)
let fp2 = String(repeating: "b2", count: 32)
expect(ShellRules.isFingerprint(fp), "a pin")
expect(!ShellRules.isFingerprint(fp.uppercased()) && !ShellRules.isFingerprint(String(fp.dropLast())) && !ShellRules.isFingerprint(nil), "not a pin")
let der = Data([0x30, 0x03, 0x02, 0x01, 0x01])
let derPin = PinRules.sha256Hex(der)
expect(derPin.count == 64 && ShellRules.isFingerprint(derPin), "sha256 hex is a pin")
expect(PinRules.sha256Hex(Data("abc".utf8)) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 of abc")
expect(PinRules.certMatches(der, pin: derPin), "the right certificate")
expect(!PinRules.certMatches(der, pin: fp) && !PinRules.certMatches(Data(), pin: derPin) && !PinRules.certMatches(nil, pin: derPin), "a wrong or empty certificate")
expect(!PinRules.certMatches(der, pin: derPin.uppercased()), "a malformed pin never matches")
let table = ["https://192.168.4.20:3333": fp]
expect(PinRules.pin(for: "https://192.168.4.20:3333", in: table) == fp, "pinned origin")
expect(PinRules.pin(for: "https://192.168.4.20:3333/api/x?y=1", in: table) == fp, "any URL on it")
expect(PinRules.pin(for: "http://192.168.4.20:3333", in: table) == nil, "http is never pinned")
expect(PinRules.pin(for: "https://aasc.work", in: ["https://aasc.work:443": fp]) == nil, "a name is never pinned")
expect(PinRules.pin(for: "https://192.168.4.21:3333", in: table) == nil, "another address")
let allow = PinRules.allowList(["https://192.168.4.20:3333", "http://100.101.102.103:3333"], ["https://192.168.4.20:3333/": fp])
expect(allow == PinRules.AllowList(origins: ["https://192.168.4.20:3333", "http://100.101.102.103:3333"], pins: ["https://192.168.4.20:3333": fp]), "allow list")
expect(PinRules.allowList(["http://192.168.4.20:3333"], nil)?.pins == [:], "no pins")
expect(PinRules.allowList(["https://192.168.4.20:3333"], nil) == nil, "an https origin without a pin")
expect(PinRules.allowList(["https://192.168.4.20:3333"], ["https://192.168.4.21:3333": fp]) == nil, "a pin for an origin not listed")
expect(PinRules.allowList(["http://192.168.4.20:3333"], ["http://192.168.4.20:3333": fp]) == nil, "a pin for an http origin")
expect(PinRules.allowList(["https://192.168.4.20:3333"], ["https://192.168.4.20:3333": "nope"]) == nil, "a bad pin")
expect(PinRules.allowList(["https://192.168.4.20:3333"], ["https://192.168.4.20:3333": fp, "https://192.168.4.20:3333/": fp2]) == nil, "two pins for one origin")
expect(PinRules.allowList(["https://8.8.8.8:3333"], ["https://8.8.8.8:3333": fp]) == nil, "a public address")
expect(PinRules.requestUrl("https://192.168.4.20:3333/api/mobile/session?x=1")?.path == "/api/mobile/session", "request url")
expect(PinRules.requestUrl("http://192.168.4.20:3333/x") == nil && PinRules.requestUrl("https://192.168.4.20/x") == nil, "http or no port")
expect(PinRules.requestUrl("https://u@192.168.4.20:3333/x") == nil && PinRules.requestUrl("https://aasc.work:443/x") == nil, "user info or a name")
expect(PinRules.timeoutMs(nil) == 15_000 && PinRules.timeoutMs(10) == 1_000 && PinRules.timeoutMs(99_000) == 30_000 && PinRules.timeoutMs(5_000) == 5_000, "timeouts in ms")
expect(PinRules.headers(["Content-Type": "application/json", "X-Aasc-Session": "abc"]) == ["Content-Type": "application/json", "X-Aasc-Session": "abc"], "headers")
expect(PinRules.headers(["Bad Name": "x"]) == nil && PinRules.headers(["X": "a\r\nSet-Cookie: y"]) == nil && PinRules.headers(["X": 1]) == nil, "bad headers")
expect(PinRules.headers(nil) == [:], "no headers")
expect(PinRules.headers(["X": "a\nb"]) == nil && PinRules.headers(["X": "a\rb"]) == nil && PinRules.headers(["X": "a\u{0}b"]) == nil, "a lone CR, LF or NUL")
expect(PinRules.requestBody(data: nil, bytes: nil) == PinRules.RequestBody(bytes: nil), "no body")
expect(PinRules.requestBody(data: NSNull(), bytes: NSNull()) == PinRules.RequestBody(bytes: nil), "null is absent")
expect(PinRules.requestBody(data: "hi", bytes: nil) == PinRules.RequestBody(bytes: Data("hi".utf8)), "a string as-is")
expect(PinRules.requestBody(data: ["a": 1], bytes: nil)?.bytes.flatMap { String(data: $0, encoding: .utf8) } == "{\"a\":1}", "an object as JSON")
expect(PinRules.requestBody(data: nil, bytes: "/wBB") == PinRules.RequestBody(bytes: Data([0xFF, 0x00, 0x41])), "raw bytes, exactly")
expect(PinRules.requestBody(data: nil, bytes: "") == PinRules.RequestBody(bytes: Data()), "empty bytes")
expect(PinRules.requestBody(data: "x", bytes: "/wBB") == nil, "data and bytes together")
expect(PinRules.requestBody(data: nil, bytes: "_-8A") == nil && PinRules.requestBody(data: nil, bytes: "data:x;base64,AAAA") == nil, "not standard base64")
expect(PinRules.requestBody(data: nil, bytes: 5) == nil, "bytes not a string")
expect(PinRules.isJson("application/json; charset=utf-8") && PinRules.isJson("application/problem+json") && !PinRules.isJson("text/plain") && !PinRules.isJson(nil), "json types")
expect((PinRules.responseData(contentType: "application/json", body: "{\"success\":true}") as? [String: Any])?["success"] as? Bool == true, "json parsed")
expect(PinRules.responseData(contentType: "application/json", body: "not json") as? String == "not json", "bad json stays text")
expect(PinRules.responseData(contentType: "text/html", body: "{\"a\":1}") as? String == "{\"a\":1}", "text stays text")
let pinnedMacs = """
[{"id":"m1","name":"kason-mac","port":3333,"lan":"192.168.4.20","tailnet":"100.101.102.103","lanAllowed":true,"tlsFingerprint":"\(fp)"}]
"""
expect(LiveActivityRules.macName(origin: "https://192.168.4.20:3333", savedMacs: pinnedMacs) == "kason-mac", "pinned home network origin")
expect(LiveActivityRules.macName(origin: "http://192.168.4.20:3333", savedMacs: pinnedMacs) == nil, "its http origin is gone")
expect(LiveActivityRules.macName(origin: "https://192.168.4.20:3333", savedMacs: savedMacs) == nil, "https without a pin")
expect(LiveActivityRules.macName(origin: "http://100.101.102.103:3333", savedMacs: pinnedMacs) == "kason-mac", "tailnet stays http")
expect(LockRules.resumeUrl(nil, shell: "capacitor://localhost", current: nil, pausedAt: 0, now: 0) == nil, "lock rules still compile")

// Full control (Dec 24 2026) = FullControlRulesTest.kt.
let fullNonce = String(repeating: "Az09_-xy", count: 4)
let fullAsk: [String: Any] = ["id": "u1", "action": "unlock", "nonce": fullNonce, "device": "dev-1234"]
expect(FullControlRules.request(fullAsk) == FullControlRequest(id: "u1", nonce: fullNonce, device: "dev-1234"), "an unlock request")
for (key, bad) in [("action", "sign"), ("nonce", "short"), ("nonce", fullNonce + "\n"), ("nonce", "aasc-mac:" + fullNonce), ("device", "a b"), ("id", "x'")] {
    expect(FullControlRules.request(fullAsk.merging([key: bad]) { _, new in new }) == nil, "refuses \(key) \(bad)")
}
expect(FullControlRules.proof(token: "token-1", nonce: fullNonce) == "62dc6df68e270adab825d005291e1329c318462961d3f4edf4453fb0e4e5de4f", "the Mac's own answer")
let fullMacs = """
[{"id":"mac-aaaa","name":"Old","port":3333,"tailnet":"100.101.102.103","lanAllowed":false,"status":"active"},{"id":"mac-bbbb","name":"Mac","port":3333,"tailnet":"100.101.102.103","lanAllowed":false,"status":"active"},{"id":"mac-cccc","name":"New","port":3333,"tailnet":"100.101.102.103","lanAllowed":false,"status":"pending"}]
"""
expect(FullControlRules.macs(origin: "http://100.101.102.103:3333", savedMacs: fullMacs).map(\.id) == ["mac-aaaa", "mac-bbbb"], "both rows of one Mac, not one still waiting")
expect(FullControlRules.macs(origin: "http://100.101.102.104:3333", savedMacs: fullMacs).isEmpty, "another address")
expect(FullControlRules.isEncrypted("https://192.168.1.5:3443") && FullControlRules.isEncrypted("http://100.101.102.103:3333") && FullControlRules.isEncrypted("http://mac.tail1.ts.net:3333"), "TLS and Tailscale")
expect(!FullControlRules.isEncrypted("http://192.168.1.5:3333") && !FullControlRules.isEncrypted("http://100.10.1.1:3333") && !FullControlRules.isEncrypted("http://100.64.evil.example") && !FullControlRules.isEncrypted(nil), "no plain http at home")
let fullEntry = "{\"deviceId\":\"dev-1234\",\"deviceToken\":\"token-1\"}"
expect(FullControlRules.token(fullEntry, device: "dev-1234") == "token-1", "this phone's key")
expect(FullControlRules.token(fullEntry, device: "dev-9999") == nil && FullControlRules.token(nil, device: "dev-1234") == nil, "another phone's row")
expect(FullControlRules.outcomeScript(id: "u1", state: "cancelled")?.contains("aasc-full-control") == true, "the answer's event")

// A call's sound in the app itself (Dec 27 2026).
let twoSamples = Data([0x00, 0x40, 0x00, 0xc0])
expect(CallAudioRules.frame("{\"t\":\"a\",\"d\":\"\(twoSamples.base64EncodedString())\"}") == .voice(twoSamples), "AASC's voice")
expect(CallAudioRules.frame("{\"t\":\"int\"}") == .interrupted, "spoken over")
expect(CallAudioRules.frame("{\"t\":\"k\"}") == .nothing && CallAudioRules.frame("{\"t\":\"a\",\"d\":\"%%\"}") == .nothing, "keepalive and unreadable sound stay here")
expect(CallAudioRules.frame("{\"t\":\"tr\",\"role\":\"you\",\"delta\":\"hi\"}") == .page && CallAudioRules.frame("{\"t\":\"closed\"}") == .page && CallAudioRules.frame("junk") == .page, "the page's frames")
expect(CallAudioRules.samples(twoSamples) == [0.5, -0.5] && CallAudioRules.samples(Data([1])) == [], "little-endian samples")
expect(CallAudioRules.pcm16([0, 1, -1, 2, .nan]) == Data([0, 0, 0xff, 0x7f, 0x01, 0x80, 0xff, 0x7f, 0, 0]), "clipped to 16 bits")
expect(CallAudioRules.microphoneFrame(Data([1, 2, 3])) == "{\"t\":\"a\",\"d\":\"AQID\"}", "a microphone frame")
var down = CallResampler(from: 48_000)
let averaged = down.add([0.25, 0.5, 0.75, 1])
expect(averaged == [0.5] && down.add([1, 1]) == [1], "48 kHz averaged, the rest carried over")
var odd = CallResampler(from: 44_100)
let tenSeconds = (0..<100).reduce(0) { n, _ in n + odd.add([Float](repeating: 0.1, count: 4_410)).count }
expect(abs(tenSeconds - 160_000) <= 100, "44.1 kHz keeps its length: \(tenSeconds)")
var slow = CallResampler(from: 8_000)
expect(slow.add([0.25, 0.5]) == [0.25, 0.25, 0.5, 0.5], "a slow headset is repeated")
var none = CallResampler(from: 48_000)
expect(none.add([]) == [], "an empty chunk")
var mic = MicrophoneWatch(now: 100)
expect(mic.state(now: 103) == .waiting && mic.state(now: 105) == .stopped, "no samples at all")
for t in 101...111 { mic.chunk([0, 0], now: Double(t)) }
expect(mic.state(now: 109) == .fine && mic.state(now: 111) == .blank, "only zeros since it started")
mic.idle(now: 111)
expect(mic.state(now: 114) == .fine, "muted: the waiting starts over")
mic.chunk([0, 0.01], now: 115)
for t in 116...140 { mic.chunk([0, 0], now: Double(t)) }
expect(mic.state(now: 140) == .fine, "a quiet person after some sound is not a fault")

print("\(checks - failures)/\(checks) checks passed")
exit(failures == 0 ? 0 : 1)
