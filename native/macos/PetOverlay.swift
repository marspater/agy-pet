import AppKit
import Carbon
import CoreGraphics
import Foundation
import WebKit

// ---------------------------------------------------------------------------
// Persisted Overlay Preferences
// ---------------------------------------------------------------------------
struct OverlayPrefs: Codable {
    var prefsVersion: Int? = 2
    var attachMode: String = "desktop" // "desktop" (all Spaces) | "antigravity" (follow window)
    var size: String = "medium"        // legacy preset alias ("small" | "medium" | "large")
    var scale: Double? = nil           // continuous zoom scale 0.60 ... 1.65 (default 1.0)
    var miniMode: Bool? = false        // Wave 2: compact Dynamic-Island-style capsule
    var edgePeek: String? = nil        // Wave 2: nil | "left" | "right" screen-edge peek
    var hotkeysEnabled: Bool? = true   // Wave 2: zero-permission Carbon global hotkeys
    var hideInFullscreen: Bool? = true // Auto-hide floating pet during fullscreen apps/games
    var offsetFromRight: Double = 36
    var offsetFromBottom: Double = 14
    var desktopX: Double? = nil
    var desktopY: Double? = nil
}

struct PetMenuItemInfo {
    let id: String
    let name: String
    let source: String
}

// ---------------------------------------------------------------------------
// Carbon Global HotKey Callback (Zero Accessibility / Input Monitoring prompts)
// ---------------------------------------------------------------------------
private func petCarbonHotKeyHandler(
    _ nextHandler: EventHandlerCallRef?,
    _ event: EventRef?,
    _ userData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let event = event, let userData = userData else {
        return OSStatus(eventNotHandledErr)
    }
    var hkId = EventHotKeyID()
    let status = GetEventParameter(
        event,
        EventParamName(kEventParamDirectObject),
        EventParamType(typeEventHotKeyID),
        nil,
        MemoryLayout<EventHotKeyID>.size,
        nil,
        &hkId
    )
    guard status == noErr else { return status }
    let app = Unmanaged<PetOverlayApp>.fromOpaque(userData).takeUnretainedValue()
    DispatchQueue.main.async {
        app.handleGlobalHotKey(id: hkId.id)
    }
    return noErr
}

// ---------------------------------------------------------------------------
// Frameless Transparent Floating Panel (supports key focus for Chinese IME!)
// ---------------------------------------------------------------------------
final class FloatingPetPanel: NSPanel {
    // Only the pet must stay on screen; transparent parts of the panel may hang past the menu bar.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

// ---------------------------------------------------------------------------
// Transparent WKWebView (DOM clicks/inputs + Pinch/Cmd-Scroll Zoom + Right-Click)
// ---------------------------------------------------------------------------
protocol PetWebViewMenuDelegate: AnyObject {
    func petWebViewRequestContextMenu(with event: NSEvent)
    func petWebViewPopulateContextMenu(_ menu: NSMenu)
    func petWebViewDidZoom(deltaScale: CGFloat)
}

final class TransparentPetWebView: WKWebView {
    weak var menuDelegate: PetWebViewMenuDelegate?

    override var isOpaque: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func rightMouseDown(with event: NSEvent) {
        menuDelegate?.petWebViewRequestContextMenu(with: event)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        menuDelegate?.petWebViewPopulateContextMenu(menu)
        return menu
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        menu.removeAllItems()
        menuDelegate?.petWebViewPopulateContextMenu(menu)
    }

    override func magnify(with event: NSEvent) {
        menuDelegate?.petWebViewDidZoom(deltaScale: event.magnification * 0.85)
    }

    override func scrollWheel(with event: NSEvent) {
        let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if mods.contains(.command) || mods.contains(.option) {
            let dy = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY * 0.004 : event.deltaY * 0.035
            if abs(dy) > 0.0005 {
                menuDelegate?.petWebViewDidZoom(deltaScale: dy)
            }
            return
        }
        super.scrollWheel(with: event)
    }
}

// ---------------------------------------------------------------------------
// Main Overlay Application Delegate
// ---------------------------------------------------------------------------
final class PetOverlayApp: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, PetWebViewMenuDelegate {
    private let baseUrl: String
    private let authToken: String
    private let trustedPort: Int
    private let dataDir: String
    private let parentPid: Int32
    private let isChinese: Bool

    private var prefs = OverlayPrefs()
    private var panel: FloatingPetPanel!
    private var webView: TransparentPetWebView!

    private var pets: [PetMenuItemInfo] = []
    private var activePetId: String = ""
    private var currentScene: String = "minimal"
    private var overlayBackdrop: Bool = false
    private var showSubagents: Bool = true
    private var subagentsAvailable: Bool = true
    private var hasCompanions: Bool = false
    private var expanded: Bool = false
    private var miniMode: Bool = false
    private var userHidden: Bool = false
    private var fullscreenHidden: Bool = false
    private var hasUrgentAlert: Bool = false
    private var edgePeekRevealed: Bool = true
    private var edgePeekTuckGraceUntil: Date = .distantPast
    private var inputFocused: Bool = false
    private var interactiveRects: [CGRect] = [CGRect(x: 35, y: 30, width: 165, height: 220)]

    // Canvas drag tracking via local event monitor (never blocks DOM buttons/inputs!)
    private var possibleDrag = false
    private var isDragging = false
    private var dragNotifiedJs = false
    private var dragStartMouse: NSPoint = .zero
    private var dragStartHome: NSPoint = .zero

    // Placement: `home` is the pet's horizontal center and the bottom of the pet + dock block, in
    // screen coordinates. The panel stays inside the screen and the page slides the pet within it,
    // so the pet itself (not its transparent panel) can reach every screen edge.
    private var home: NSPoint = .zero
    private var bodyHalfWidth: CGFloat = 62 // half the visible pet / dock width
    private var miniHalfWidth: CGFloat = 63 // the same for the mini capsule
    private var coreHeight: CGFloat = 214   // stage top down to the panel bottom
    private var headroom: CGFloat = 58      // empty stage above the pet's head
    private var petFlipped = false          // banners open below the pet
    private var pushedLayout = ""
    private var frameAnimationUntil: Date = .distantPast
    private let homeReferenceWidth: CGFloat = 316 // saved positions are the origin of a panel this wide
    private let edgeMargin: CGFloat = 6

    private var menuOpen = false
    private var lastGazeX: Int = -99999
    private var lastGazeY: Int = -99999
    private var lastAgyFrame: NSRect? = nil
    private var previousFrontApp: NSRunningApplication? = nil
    private var resizeGraceUntil: Date = .distantPast

    private var gazeTimer: Timer?
    private var windowTimer: Timer?
    private var watchdogTimer: Timer?
    private var zoomSaveTimer: Timer?
    private var edgeTuckTimer: Timer?
    private var eventMonitor: Any?
    private var globalMouseMonitor: Any?
    private var hotKeyHandlerRef: EventHandlerRef?
    private var hotKeyRefs: [EventHotKeyRef?] = []
    private var hiddenStatusItem: NSStatusItem? = nil

    init(baseUrl: String, authToken: String, trustedPort: Int, dataDir: String, parentPid: Int32, isChinese: Bool) {
        self.baseUrl = baseUrl
        self.authToken = authToken
        self.trustedPort = trustedPort
        self.dataDir = dataDir
        self.parentPid = parentPid
        self.isChinese = isChinese
        super.init()
        loadPrefs()
        self.miniMode = prefs.miniMode ?? false
        if prefs.edgePeek != nil {
            self.edgePeekRevealed = false
        }
    }

    private func t(_ zh: String, _ en: String) -> String {
        isChinese ? zh : en
    }

    private var prefsFileUrl: URL {
        URL(fileURLWithPath: dataDir).appendingPathComponent("overlay_prefs.json")
    }

    private func currentScale() -> CGFloat {
        let raw: Double
        if let sc = prefs.scale {
            raw = sc
        } else {
            switch prefs.size {
            case "small": raw = 0.78
            case "large": raw = 1.26
            default:      raw = 1.0
            }
        }
        return CGFloat(min(1.65, max(0.60, raw)))
    }

    private func loadPrefs() {
        guard let data = try? Data(contentsOf: prefsFileUrl),
              var decoded = try? JSONDecoder().decode(OverlayPrefs.self, from: data) else {
            return
        }
        // Migrate legacy v1 default ("antigravity") -> "desktop" so pet stays visible across Spaces
        if (decoded.prefsVersion ?? 1) < 2 {
            decoded.prefsVersion = 2
            if decoded.attachMode == "antigravity" {
                decoded.attachMode = "desktop"
            }
            prefs = decoded
            savePrefs()
            return
        }
        prefs = decoded
    }

    private func savePrefs() {
        try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(prefs) {
            try? data.write(to: prefsFileUrl, options: .atomic)
        }
    }

    private func targetPanelSize() -> NSSize {
        if miniMode {
            return NSSize(width: 214, height: 50)
        }
        let sc = currentScale()
        let stageH = (166.0 * sc).rounded()
        if expanded {
            let w = max(348, (316.0 * max(1.0, sc * 0.94)).rounded())
            let h = max(490, (382.0 + stageH).rounded())
            return NSSize(width: w, height: h)
        }
        let baseW = max(276, (316.0 * (0.78 + 0.22 * sc)).rounded())
        let baseH = max(246, (140.0 + stageH).rounded())
        let extraW: CGFloat = (showSubagents && hasCompanions) ? (74.0 * sc).rounded() : 0
        return NSSize(width: baseW + extraW, height: baseH)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        home = initialHome()
        let initFrame = petLayout().frame

        panel = FloatingPetPanel(
            contentRect: initFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .statusBar
        panel.hidesOnDeactivate = false
        panel.isMovable = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.ignoresMouseEvents = false

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        // The token is sent via stdin, not argv, and injected only into the local main frame.
        // The launcher generates exactly 64 lowercase hexadecimal characters.
        let tokenScript = "if (location.origin === 'http://127.0.0.1:\(trustedPort)') { Object.defineProperty(window, '__AGY_OVERLAY_TOKEN', {value:'\(authToken)', writable:false, configurable:false}); }"
        config.userContentController.addUserScript(WKUserScript(source: tokenScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(self, name: "petOverlay")
        config.preferences.setValue(false, forKey: "developerExtrasEnabled")

        webView = TransparentPetWebView(frame: NSRect(origin: .zero, size: initFrame.size), configuration: config)
        webView.navigationDelegate = self
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }
        webView.menuDelegate = self
        panel.contentView = webView

        loadPage()

        if prefs.attachMode == "desktop", prefs.edgePeek != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                self?.pushEdgePeekToJs()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.95) { [weak self] in
                self?.pushEdgePeekToJs()
            }
        }

        panel.orderFrontRegardless()

        // Wave 2: Zero-permission Carbon Global Hotkeys (Ctrl+Opt+P / K / M)
        if prefs.hotkeysEnabled != false {
            registerGlobalHotKeys()
        }

        // Local monitor: intercept right-click / Ctrl-click BEFORE WKContentView swallows it,
        // and track smooth window drag initiated only from pet canvas or mini capsule.
        eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.rightMouseDown, .leftMouseDown, .leftMouseDragged, .leftMouseUp]) { [weak self] event in
            guard let self = self else { return event }
            if event.window === self.panel {
                let isRightClick = event.type == .rightMouseDown
                let isCtrlClick = event.type == .leftMouseDown && event.modifierFlags.contains(.control)
                if isRightClick || isCtrlClick {
                    let pt = event.locationInWindow
                    DispatchQueue.main.async { [weak self] in
                        self?.presentContextMenu(atWindowPoint: pt)
                    }
                    return nil
                }
            }
            if event.type == .leftMouseDragged || event.type == .leftMouseUp {
                self.handleMonitoredMouse(event)
            }
            return event
        }

        // Global click monitor: clicking anywhere outside the expanded overlay smoothly collapses the banner stack
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            guard let self = self, self.expanded, !self.menuOpen, self.panel != nil else { return }
            self.releaseInputFocus() // the click already chose the next app
            // Global monitors only see clicks that went to other apps, including through transparent panel areas.
            self.webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.collapsePopover()", completionHandler: nil)
        }

        // 25Hz global mouse gaze tracking + smart multi-rect click-through + edge-peek hover
        gazeTimer = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in
            self?.tickPointerAndHitTest()
        }
        if let t = gazeTimer { RunLoop.main.add(t, forMode: .common) }

        // 5Hz Antigravity window anchor & occlusion-aware visibility sync
        windowTimer = Timer.scheduledTimer(withTimeInterval: 0.20, repeats: true) { [weak self] _ in
            self?.tickWindowAnchor()
        }
        if let t = windowTimer { RunLoop.main.add(t, forMode: .common) }

        // Re-assert overlay visibility smoothly across macOS Space swipes & display changes
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(handleActiveSpaceChanged),
            name: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleScreenParametersChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )

        // Parent sidecar watchdog
        if parentPid > 1 {
            watchdogTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                let alive = (kill(self.parentPid, 0) == 0) || (errno == EPERM)
                if !alive {
                    NSApp.terminate(nil)
                }
            }
            if let t = watchdogTimer { RunLoop.main.add(t, forMode: .common) }
        }
    }

    private func loadPage() {
        var urlStr = baseUrl
        let sep = urlStr.contains("?") ? "&" : "?"
        let scStr = String(format: "%.2f", Double(currentScale()))
        urlStr += "\(sep)size=\(prefs.size)&scale=\(scStr)"
        if miniMode { urlStr += "&mini=1" }
        if prefs.attachMode == "desktop", let side = prefs.edgePeek {
            let strip = Int(edgePeekVisibleStrip().rounded())
            urlStr += "&edgePeek=\(side)&peekStrip=\(strip)"
        }
        if let url = URL(string: urlStr) {
            webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        removeHiddenStatusItem()
        unregisterGlobalHotKeys()
    }

    // -----------------------------------------------------------------------
    // Wave 2: Zero-Permission Carbon Global Hotkeys (⌃⌥P / ⌃⌥K / ⌃⌥M)
    // -----------------------------------------------------------------------
    private func registerGlobalHotKeys() {
        unregisterGlobalHotKeys()
        if hotKeyHandlerRef == nil {
            var eventType = EventTypeSpec(
                eventClass: OSType(kEventClassKeyboard),
                eventKind: UInt32(kEventHotKeyPressed)
            )
            let selfPtr = Unmanaged.passUnretained(self).toOpaque()
            InstallEventHandler(
                GetApplicationEventTarget(),
                petCarbonHotKeyHandler,
                1,
                &eventType,
                selfPtr,
                &hotKeyHandlerRef
            )
        }
        let mods = UInt32(controlKey | optionKey)
        let sig: OSType = 0x41475054 // 'AGPT'
        let specs: [(UInt32, UInt32)] = [
            (1, UInt32(kVK_ANSI_P)), // Ctrl+Opt+P: Show / Hide
            (2, UInt32(kVK_ANSI_K)), // Ctrl+Opt+K: Quick Compose / Reply
            (3, UInt32(kVK_ANSI_M)), // Ctrl+Opt+M: Toggle Mini Capsule
        ]
        for (id, keyCode) in specs {
            var ref: EventHotKeyRef?
            let hkId = EventHotKeyID(signature: sig, id: id)
            let status = RegisterEventHotKey(keyCode, mods, hkId, GetApplicationEventTarget(), 0, &ref)
            if status == noErr {
                hotKeyRefs.append(ref)
            }
        }
    }

    private func unregisterGlobalHotKeys() {
        for ref in hotKeyRefs {
            if let r = ref {
                UnregisterEventHotKey(r)
            }
        }
        hotKeyRefs.removeAll()
    }

    private func showHiddenStatusItem() {
        guard hiddenStatusItem == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = item.button {
            if let img = sfIcon("pawprint.fill") ?? sfIcon("pawprint") {
                btn.image = img
            } else {
                btn.title = "🐾"
            }
            btn.toolTip = t("点击恢复 Antigravity 悬浮宠 (⌃⌥P)", "Click to show Antigravity Pet (⌃⌥P)")
            btn.target = self
            btn.action = #selector(statusItemRestoreClicked)
        }
        hiddenStatusItem = item
    }

    private func removeHiddenStatusItem() {
        if let item = hiddenStatusItem {
            NSStatusBar.system.removeStatusItem(item)
            hiddenStatusItem = nil
        }
    }

    private func hidePet() {
        guard panel != nil else { return }
        if expanded {
            expanded = false
            webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.collapsePopover()", completionHandler: nil)
        }
        if inputFocused { setInputFocusMode(false) }
        userHidden = true
        panel.orderOut(nil)
        showHiddenStatusItem()
    }

    private func showPet() {
        guard panel != nil else { return }
        userHidden = false
        removeHiddenStatusItem()
        panel.orderFrontRegardless()
        if prefs.edgePeek != nil {
            setEdgePeekRevealed(true, animated: true)
        }
    }

    @objc private func statusItemRestoreClicked() {
        showPet()
    }

    func handleGlobalHotKey(id: UInt32) {
        guard panel != nil else { return }
        switch id {
        case 1: // ⌃⌥P: Toggle Show / Hide (or un-tuck from Edge Peek)
            if userHidden || !panel.isVisible {
                showPet()
            } else if prefs.edgePeek != nil && !edgePeekRevealed {
                setEdgePeekRevealed(true, animated: true)
            } else {
                hidePet()
            }
        case 2: // ⌃⌥K: Summon & Open Quick Compose / Reply
            userHidden = false
            removeHiddenStatusItem()
            panel.orderFrontRegardless()
            if prefs.edgePeek != nil && !edgePeekRevealed {
                setEdgePeekRevealed(true, animated: true)
            }
            if miniMode {
                applyMiniMode(false, notifyJs: true)
            }
            webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.openQuickCompose()", completionHandler: nil)
        case 3: // ⌃⌥M: Toggle Mini Capsule Mode
            userHidden = false
            removeHiddenStatusItem()
            panel.orderFrontRegardless()
            applyMiniMode(!miniMode, notifyJs: true)
        default:
            break
        }
    }

    // -----------------------------------------------------------------------
    // Continuous Zoom Scaling & Mini Mode Helpers
    // -----------------------------------------------------------------------
    private func applyScale(_ rawScale: CGFloat, notifyJs: Bool, showHud: Bool) {
        var clamped = min(1.65, max(0.60, rawScale))
        // Gentle snap detent near 100%
        if abs(clamped - 1.0) < 0.018 { clamped = 1.0 }
        let rounded = (Double(clamped) * 100.0).rounded() / 100.0
        prefs.scale = rounded
        prefs.size = rounded < 0.88 ? "small" : (rounded > 1.15 ? "large" : "medium")
        if miniMode {
            applyMiniMode(false, notifyJs: true)
        }
        applyLayout()
        if notifyJs {
            let hudArg = showHud ? "true" : "false"
            webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setScale(\(rounded), \(hudArg))", completionHandler: nil)
        }
        zoomSaveTimer?.invalidate()
        zoomSaveTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: false) { [weak self] _ in
            self?.savePrefs()
        }
    }

    func petWebViewDidZoom(deltaScale: CGFloat) {
        let next = currentScale() * (1.0 + deltaScale)
        applyScale(next, notifyJs: true, showHud: true)
    }

    private func applyMiniMode(_ on: Bool, notifyJs: Bool) {
        if miniMode == on { return }
        miniMode = on
        prefs.miniMode = on
        if on && expanded {
            expanded = false
        }
        savePrefs()
        applyLayout()
        if notifyJs {
            webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setMiniMode(\(on ? "true" : "false"))", completionHandler: nil)
        }
        if prefs.attachMode == "desktop", prefs.edgePeek != nil {
            applyEdgePeekPosition(animated: true)
        }
    }

    // -----------------------------------------------------------------------
    // Wave 2: Screen Edge-Docking Peek ("偷看")
    // -----------------------------------------------------------------------
    private func screen(near pt: NSPoint) -> NSScreen? {
        NSScreen.screens.min { distance(from: pt, to: $0.frame) < distance(from: pt, to: $1.frame) }
    }

    private func distance(from pt: NSPoint, to r: NSRect) -> CGFloat {
        hypot(max(r.minX - pt.x, 0, pt.x - r.maxX), max(r.minY - pt.y, 0, pt.y - r.maxY))
    }

    private var homeScreen: NSScreen? { screen(near: NSPoint(x: home.x, y: home.y + 60)) }

    private func edgePeekVisibleStrip() -> CGFloat {
        if miniMode { return 48 }
        let sc = currentScale()
        let base: CGFloat = hasUrgentAlert ? 96 : 84
        return (base * min(1.35, max(0.75, sc))).rounded()
    }

    private var bodyMetrics: (half: CGFloat, core: CGFloat, headroom: CGFloat) {
        miniMode ? (miniHalfWidth, 50, 0) : (bodyHalfWidth, coreHeight, headroom)
    }

    private func clampedHome(_ p: NSPoint, on scr: NSScreen) -> NSPoint {
        let vf = scr.visibleFrame
        let m = bodyMetrics
        let minX = vf.minX + m.half + edgeMargin
        let maxX = vf.maxX - m.half - edgeMargin
        let minY = scr.frame.minY - 10 + edgeMargin // the dock pill sits 10pt above the panel bottom
        let maxY = vf.maxY - edgeMargin - m.core + m.headroom
        return NSPoint(x: min(max(p.x, minX), max(minX, maxX)), y: min(max(p.y, minY), max(minY, maxY)))
    }

    private func petLayout() -> (frame: NSRect, shift: CGFloat, flipped: Bool) {
        let size = targetPanelSize()
        guard let scr = homeScreen else { return (NSRect(origin: home, size: size), 0, false) }
        let vf = scr.visibleFrame
        let m = bodyMetrics
        let side = prefs.attachMode == "desktop" && !isDragging ? prefs.edgePeek : nil
        var pos = home
        if side == "left" { pos.x = vf.minX }
        if side == "right" { pos.x = vf.maxX }
        if !isDragging { pos = clampedHome(pos, on: scr) }

        // Open banners below the pet when there is too little room above its head.
        var flipped = petFlipped && !miniMode
        if !isDragging && !miniMode {
            let above = vf.maxY - (pos.y + m.core - m.headroom)
            let below = pos.y - vf.minY
            flipped = above < (expanded ? 330 : 100) && below > above
        }
        var height = size.height
        let top = pos.y + m.core
        if expanded { height = min(height, max(m.core, flipped ? top - vf.minY : vf.maxY - pos.y)) }
        let y = (flipped ? top - height : pos.y).rounded()

        if let side = side, !edgePeekRevealed {
            let strip = edgePeekVisibleStrip()
            let x = side == "left" ? vf.minX - size.width + strip : vf.maxX - strip
            // The page draws the tucked pet in the visible strip itself; the capsule has to slide there.
            let slide = miniMode ? (size.width / 2 - m.half - edgeMargin) * (side == "left" ? 1 : -1) : 0
            return (NSRect(x: x.rounded(), y: y, width: size.width, height: height.rounded()), slide.rounded(), flipped)
        }
        let x = min(max(pos.x - size.width / 2, vf.minX), max(vf.minX, vf.maxX - size.width)).rounded()
        let shift = (pos.x - x - size.width / 2).rounded()
        return (NSRect(x: x, y: y, width: size.width, height: height.rounded()), shift, flipped)
    }

    private func pushLayoutToJs(shift: CGFloat, flipped: Bool, animated: Bool) {
        let args = "\(Int(shift)), \(flipped)"
        guard args != pushedLayout else { return }
        pushedLayout = args
        webView?.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setPetLayout(\(args), \(animated))", completionHandler: nil)
    }

    private func applyLayout(animated: Bool = false) {
        guard panel != nil, animated || isDragging || Date() >= frameAnimationUntil else { return }
        let next = petLayout()
        petFlipped = next.flipped
        pushLayoutToJs(shift: next.shift, flipped: next.flipped, animated: animated)
        let old = panel.frame
        guard old != next.frame else { return }
        let resized = old.size != next.frame.size
        if resized { resizeGraceUntil = Date().addingTimeInterval(0.32) }
        if animated {
            frameAnimationUntil = Date().addingTimeInterval(0.28)
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.24
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().setFrame(next.frame, display: true)
            }
        } else if resized {
            panel.setFrame(next.frame, display: true)
        } else {
            panel.setFrameOrigin(next.frame.origin)
        }
        guard resized else { return }
        let syncJs = "window.__petOverlay && window.__petOverlay.syncBounds && window.__petOverlay.syncBounds()"
        for delay in animated ? [0.04, 0.30] : [0.04, 0.14] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.webView.evaluateJavaScript(syncJs, completionHandler: nil)
            }
        }
    }

    /// Ends a running slide at its destination so it cannot fight a drag.
    private func finishFrameAnimation() {
        guard Date() < frameAnimationUntil else { return }
        frameAnimationUntil = .distantPast
        let target = petLayout().frame
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0
            panel.animator().setFrame(target, display: true)
        }
    }

    private func saveHome() {
        prefs.desktopX = Double(home.x - homeReferenceWidth / 2)
        prefs.desktopY = Double(home.y)
        savePrefs()
    }

    private func pushEdgePeekToJs() {
        let side = prefs.edgePeek ?? ""
        let rev = edgePeekRevealed ? "true" : "false"
        let strip = Int(edgePeekVisibleStrip().rounded())
        webView?.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setEdgePeek('\(side)', \(rev), \(strip))", completionHandler: nil)
    }

    private func applyEdgePeekPosition(animated: Bool) {
        guard prefs.attachMode == "desktop", prefs.edgePeek != nil, panel != nil else { return }
        applyLayout(animated: animated)
        pushEdgePeekToJs()
    }

    private func setEdgePeekRevealed(_ revealed: Bool, animated: Bool) {
        edgeTuckTimer?.invalidate()
        edgeTuckTimer = nil
        if edgePeekRevealed == revealed { return }
        edgePeekRevealed = revealed
        applyEdgePeekPosition(animated: animated)
    }

    private func setEdgePeekDock(_ side: String?) {
        edgeTuckTimer?.invalidate()
        edgeTuckTimer = nil
        if side == nil, let old = prefs.edgePeek, let scr = homeScreen {
            home = clampedHome(NSPoint(x: old == "left" ? scr.visibleFrame.minX : scr.visibleFrame.maxX, y: home.y), on: scr)
        }
        prefs.edgePeek = side
        if side != nil {
            prefs.attachMode = "desktop"
            edgePeekRevealed = false
            edgePeekTuckGraceUntil = Date().addingTimeInterval(0.75)
            savePrefs()
            applyEdgePeekPosition(animated: true)
        } else {
            edgePeekRevealed = true
            applyLayout(animated: true)
            saveHome()
            pushEdgePeekToJs()
        }
    }

    @objc private func handleActiveSpaceChanged() {
        let reinforce = { [weak self] in
            guard let self = self, self.panel != nil, !self.userHidden, !self.fullscreenHidden else { return }
            self.panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            self.panel.level = .statusBar
            if self.prefs.attachMode == "desktop" {
                self.applyLayout()
                self.panel.orderFrontRegardless()
            } else {
                self.tickWindowAnchor()
            }
        }
        reinforce()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16, execute: reinforce)
    }

    @objc private func handleScreenParametersChanged() {
        guard !userHidden, !fullscreenHidden else { return }
        if prefs.attachMode == "desktop" {
            applyLayout()
            panel.orderFrontRegardless()
        } else {
            tickWindowAnchor()
        }
    }

    // -----------------------------------------------------------------------
    // Activate Antigravity Window & Focus Management for Chinese Pinyin IME
    // -----------------------------------------------------------------------
    private func releaseInputFocus() {
        inputFocused = false
        previousFrontApp = nil
    }

    func applicationDidResignActive(_ notification: Notification) {
        releaseInputFocus()
    }

    private func activateAntigravity() {
        releaseInputFocus()
        for app in NSWorkspace.shared.runningApplications {
            if app.bundleIdentifier == "com.google.antigravity" ||
               (app.localizedName == "Antigravity" && app.bundleIdentifier?.contains("helper") != true) {
                if let url = app.bundleURL {
                    let cfg = NSWorkspace.OpenConfiguration()
                    cfg.activates = true
                    NSWorkspace.shared.openApplication(at: url, configuration: cfg, completionHandler: nil)
                }
                if #available(macOS 14.0, *) {
                    if NSApp.isActive {
                        NSApp.yieldActivation(to: app)
                    }
                    app.activate()
                } else {
                    app.activate(options: [.activateIgnoringOtherApps])
                }
                return
            }
        }
    }

    private func setInputFocusMode(_ active: Bool) {
        let hadFocus = inputFocused
        inputFocused = active
        if active {
            if let front = NSWorkspace.shared.frontmostApplication,
               front.processIdentifier != ProcessInfo.processInfo.processIdentifier {
                previousFrontApp = front
            }
            panel.ignoresMouseEvents = false
            if #available(macOS 14.0, *) {
                NSApp.activate()
            } else {
                NSApp.activate(ignoringOtherApps: true)
            }
            panel.makeKeyAndOrderFront(nil)
        } else {
            // Hand focus back only if the pet still holds it; the user may have moved on already.
            guard hadFocus, NSApp.isActive else {
                previousFrontApp = nil
                return
            }
            if let prev = previousFrontApp, !prev.isTerminated {
                if #available(macOS 14.0, *) {
                    NSApp.yieldActivation(to: prev)
                    prev.activate()
                } else {
                    prev.activate(options: [.activateIgnoringOtherApps])
                }
            } else {
                activateAntigravity()
            }
            previousFrontApp = nil
        }
    }

    // -----------------------------------------------------------------------
    // Canvas-Only Smooth Window Dragging
    // -----------------------------------------------------------------------
    private func handleMonitoredMouse(_ event: NSEvent) {
        guard possibleDrag else { return }
        if event.type == .leftMouseDragged {
            let cur = NSEvent.mouseLocation
            let dx = cur.x - dragStartMouse.x
            let dy = cur.y - dragStartMouse.y
            if !isDragging && hypot(dx, dy) > 5.0 {
                isDragging = true
                if !dragNotifiedJs {
                    dragNotifiedJs = true
                    webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.markDragged()", completionHandler: nil)
                }
            }
            if isDragging {
                home = NSPoint(x: dragStartHome.x + dx, y: dragStartHome.y + dy)
                applyLayout()
            }
        } else if event.type == .leftMouseUp {
            endDrag()
        }
    }

    private func endDrag() {
        let wasDragging = isDragging
        possibleDrag = false
        isDragging = false
        dragNotifiedJs = false
        if wasDragging {
            persistDraggedPosition()
        }
    }

    private func persistDraggedPosition() {
        guard let scr = homeScreen else { return }
        let vf = scr.visibleFrame
        let half = bodyMetrics.half
        if prefs.attachMode == "antigravity", let agy = lastAgyFrame ?? findAntigravityWindowState()?.frame {
            home = clampedHome(home, on: scr)
            prefs.offsetFromRight = Double(agy.maxX - home.x - homeReferenceWidth / 2)
            prefs.offsetFromBottom = Double(home.y - agy.minY)
            savePrefs()
            applyLayout()
            return
        }
        // Pushing the pet itself past an outer screen wall activates Edge-Docking Peek ("偷看")!
        let pastLeft = vf.minX - (home.x - half)
        let pastRight = home.x + half - vf.maxX
        let midY = home.y + 60
        if pastLeft > 28, !isPointOnAnyScreen(NSPoint(x: scr.frame.minX - 20, y: midY)) {
            prefs.edgePeek = "left"
        } else if pastRight > 28, !isPointOnAnyScreen(NSPoint(x: scr.frame.maxX + 20, y: midY)) {
            prefs.edgePeek = "right"
        } else {
            prefs.edgePeek = nil // dragging back onto the screen undocks
        }
        edgePeekRevealed = prefs.edgePeek == nil

        // Gentle magnetic snapping within 26pt of the screen edges
        let snap: CGFloat = 26
        if pastLeft > -snap { home.x = vf.minX + half + edgeMargin }
        if pastRight > -snap { home.x = vf.maxX - half - edgeMargin }
        if abs(home.y - vf.minY) < snap { home.y = vf.minY - 10 + edgeMargin }
        home = clampedHome(home, on: scr)
        saveHome()
        applyLayout(animated: prefs.edgePeek != nil)
        pushEdgePeekToJs()
    }

    // -----------------------------------------------------------------------
    // Multi-Monitor Safe CoreGraphics -> AppKit Antigravity Window Detection
    // -----------------------------------------------------------------------
    private func findAntigravityWindowState() -> (frame: NSRect, occluded: Bool)? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 1080
        let selfPid = ProcessInfo.processInfo.processIdentifier

        var agyFrame: NSRect? = nil
        var windowsAbove: [NSRect] = []

        for info in list {
            let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
            if layer != 0 { continue }
            let ownerPid = (info[kCGWindowOwnerPID as String] as? Int32) ?? 0
            if ownerPid == selfPid { continue }

            guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
                  let cgRect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else {
                continue
            }
            if cgRect.width < 120 || cgRect.height < 120 { continue }

            let appKitRect = NSRect(
                x: cgRect.origin.x,
                y: primaryHeight - cgRect.origin.y - cgRect.height,
                width: cgRect.width,
                height: cgRect.height
            )

            let owner = (info[kCGWindowOwnerName as String] as? String) ?? ""
            if owner == "Antigravity" && cgRect.width >= 320 && cgRect.height >= 220 {
                agyFrame = appKitRect
                break
            } else {
                windowsAbove.append(appKitRect)
            }
        }

        guard let frame = agyFrame else { return nil }

        // Check occlusion where the pet stands
        let anchorPt = NSPoint(x: home.x, y: home.y + 90)
        let occluded = windowsAbove.contains { $0.contains(anchorPt) }
        return (frame, occluded)
    }

    private func isPointOnAnyScreen(_ pt: NSPoint) -> Bool {
        NSScreen.screens.contains { $0.frame.contains(pt) }
    }

    private func homeFollowing(_ agy: NSRect) -> NSPoint {
        NSPoint(
            x: agy.maxX - CGFloat(prefs.offsetFromRight) - homeReferenceWidth / 2,
            y: agy.minY + CGFloat(prefs.offsetFromBottom)
        )
    }

    private func bottomRightHome() -> NSPoint {
        let vf = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        return NSPoint(x: vf.maxX - 28 - homeReferenceWidth / 2, y: vf.minY + 18)
    }

    private func initialHome() -> NSPoint {
        if prefs.attachMode == "desktop", let dx = prefs.desktopX, let dy = prefs.desktopY {
            let saved = NSPoint(x: CGFloat(dx) + homeReferenceWidth / 2, y: CGFloat(dy))
            if isPointOnAnyScreen(NSPoint(x: saved.x, y: saved.y + 40)) { return saved }
        }
        if let st = findAntigravityWindowState() {
            lastAgyFrame = st.frame
            return homeFollowing(st.frame)
        }
        return bottomRightHome()
    }

    private func isOtherAppFullscreen() -> Bool {
        guard let front = NSWorkspace.shared.frontmostApplication else { return false }
        let frontPid = front.processIdentifier
        if frontPid == ProcessInfo.processInfo.processIdentifier { return false }
        let frontName = front.localizedName ?? ""
        if frontName == "Antigravity" || frontName == "Finder" || frontName == "Dock" { return false }

        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
            return false
        }
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return false }

        // On notched displays a fullscreen window is no taller than a zoomed one, but macOS puts a
        // backdrop right above the wallpaper level only behind real fullscreen windows.
        let backdropLayer = Int(CGWindowLevelForKey(.desktopWindow)) + 1
        let backdrops: [CGRect] = list.compactMap { info in
            guard info[kCGWindowLayer as String] as? Int == backdropLayer,
                  info[kCGWindowOwnerName as String] as? String == "WindowManager",
                  let bounds = info[kCGWindowBounds as String] as? [String: Any] else { return nil }
            return CGRect(dictionaryRepresentation: bounds as CFDictionary)
        }

        for info in list {
            let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
            if layer != 0 { continue }
            let ownerPid = (info[kCGWindowOwnerPID as String] as? Int32) ?? 0
            if ownerPid != frontPid { continue }
            guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
                  let cgRect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else {
                continue
            }
            // True macOS fullscreen covers the entire display frame (including the menu bar),
            // whereas a maximized normal window leaves menu bar / dock visible.
            let center = NSPoint(x: cgRect.midX, y: screens[0].frame.height - cgRect.midY)
            guard let scr = screens.first(where: { $0.frame.contains(center) }) else { continue }
            let onBackdrop = backdrops.contains { $0.contains(CGPoint(x: cgRect.midX, y: cgRect.midY)) }
            let fullHeight = scr.frame.height - (onBackdrop ? scr.safeAreaInsets.top + 1 : 0)
            if cgRect.width >= scr.frame.width - 2 && cgRect.height >= fullHeight - 2 {
                return true
            }
        }
        return false
    }

    private func tickWindowAnchor() {
        guard !isDragging && !possibleDrag else { return }
        if userHidden { return }

        if prefs.hideInFullscreen != false && !menuOpen && !expanded && !inputFocused {
            let fs = isOtherAppFullscreen()
            if fs {
                if !fullscreenHidden {
                    fullscreenHidden = true
                    if panel.isVisible { panel.orderOut(nil) }
                }
                return
            } else if fullscreenHidden {
                fullscreenHidden = false
                if prefs.attachMode == "desktop" && !panel.isVisible {
                    panel.orderFrontRegardless()
                }
            }
        } else if fullscreenHidden {
            fullscreenHidden = false
        }

        if prefs.attachMode == "desktop" {
            applyLayout()
            if !panel.isVisible {
                panel.orderFrontRegardless()
            }
            return
        }

        if let st = findAntigravityWindowState() {
            lastAgyFrame = st.frame
            if !expanded { home = homeFollowing(st.frame) }
            applyLayout()
            let shouldShow = !st.occluded || menuOpen || expanded || inputFocused
            if shouldShow && !panel.isVisible {
                panel.orderFrontRegardless()
            } else if !shouldShow && panel.isVisible {
                panel.orderOut(nil)
            }
        } else {
            if panel.isVisible && !menuOpen && !inputFocused {
                panel.orderOut(nil)
            }
        }
    }

    // -----------------------------------------------------------------------
    // Global Mouse Gaze + Multi-Rect Click-Through + Edge-Peek Hover Slide
    // -----------------------------------------------------------------------
    private func tickPointerAndHitTest() {
        guard panel != nil, panel.isVisible else { return }
        if possibleDrag && NSEvent.pressedMouseButtons & 1 == 0 { endDrag() } // missed the mouse-up

        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        let localX = mouse.x - frame.minX
        let localY = frame.maxY - mouse.y // CSS top-left coordinates

        // Edge-Docking Peek hover-to-slide-out & auto-tuck
        let tuckedStageBand: NSRect = {
            if miniMode { return frame.insetBy(dx: -8, dy: -6) }
            let bottom = petFlipped ? frame.maxY - coreHeight : frame.minY
            return NSRect(x: frame.minX - 6, y: bottom - 4, width: frame.width + 12, height: coreHeight + 10)
        }()
        if prefs.attachMode == "desktop", prefs.edgePeek != nil, !isDragging && !possibleDrag {
            let hoverZone = edgePeekRevealed ? frame.insetBy(dx: -8, dy: -6) : tuckedStageBand
            if hoverZone.contains(mouse) {
                if !edgePeekRevealed {
                    if Date() >= edgePeekTuckGraceUntil {
                        setEdgePeekRevealed(true, animated: true)
                    }
                } else {
                    edgeTuckTimer?.invalidate()
                    edgeTuckTimer = nil
                }
            } else if edgePeekRevealed && !expanded && !inputFocused && !menuOpen {
                if edgeTuckTimer == nil {
                    edgeTuckTimer = Timer.scheduledTimer(withTimeInterval: 0.65, repeats: false) { [weak self] _ in
                        guard let self = self else { return }
                        self.edgeTuckTimer = nil
                        if !self.expanded && !self.inputFocused && !self.menuOpen && !self.isDragging {
                            self.setEdgePeekRevealed(false, animated: true)
                        }
                    }
                }
            }
        }

        let tuckedEdgeHover = (prefs.edgePeek != nil && !edgePeekRevealed && tuckedStageBand.contains(mouse))
        if isDragging || possibleDrag || menuOpen || inputFocused || tuckedEdgeHover || (expanded && Date() < resizeGraceUntil && frame.contains(mouse)) {
            if panel.ignoresMouseEvents { panel.ignoresMouseEvents = false }
        } else {
            let pt = CGPoint(x: localX, y: localY)
            let inside = interactiveRects.contains { $0.contains(pt) }
            let shouldIgnore = !inside
            if panel.ignoresMouseEvents != shouldIgnore {
                panel.ignoresMouseEvents = shouldIgnore
            }
        }

        if !miniMode {
            let ix = Int(localX.rounded())
            let iy = Int(localY.rounded())
            if abs(ix - lastGazeX) >= 2 || abs(iy - lastGazeY) >= 2 {
                lastGazeX = ix
                lastGazeY = iy
                webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setGlobalPointer(\(ix),\(iy))", completionHandler: nil)
            }
        }
    }

    // -----------------------------------------------------------------------
    // JS -> Swift Bridge Messages
    // -----------------------------------------------------------------------
    private func isTrustedPage(_ url: URL?) -> Bool {
        guard let url = url, url.scheme == "http", url.host == "127.0.0.1",
              url.port == trustedPort, url.user == nil, url.password == nil else { return false }
        return url.path == "/" || url.path == "/index.html"
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = navigationAction.targetFrame?.isMainFrame == true && isTrustedPage(navigationAction.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.isForMainFrame && isTrustedPage(navigationResponse.response.url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushedLayout = ""
        applyLayout()
        if prefs.edgePeek != nil { pushEdgePeekToJs() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadPage()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.loadPage() }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "petOverlay", message.frameInfo.isMainFrame,
              origin.protocol == "http", origin.host == "127.0.0.1", origin.port == trustedPort,
              isTrustedPage(message.frameInfo.request.url),
              let body = message.body as? [String: Any],
              let msgType = body["type"] as? String else {
            return
        }

        switch msgType {
        case "beginPossibleDrag":
            // The message is async: on a quick tap the button may already be up again.
            guard NSEvent.pressedMouseButtons & 1 == 1 else { break }
            finishFrameAnimation()
            let now = petLayout()
            possibleDrag = true
            isDragging = false
            dragNotifiedJs = false
            dragStartMouse = NSEvent.mouseLocation
            dragStartHome = NSPoint(
                x: now.frame.midX + now.shift,
                y: now.flipped ? now.frame.maxY - bodyMetrics.core : now.frame.minY
            )
            panel.ignoresMouseEvents = false

        case "openContextMenu":
            let cssX = (body["x"] as? Double) ?? Double(panel.frame.width / 2)
            let cssY = (body["y"] as? Double) ?? Double(panel.frame.height / 2)
            let winPt = NSPoint(x: CGFloat(cssX), y: max(8, panel.frame.height - CGFloat(cssY)))
            DispatchQueue.main.async { [weak self] in
                self?.presentContextMenu(atWindowPoint: winPt)
            }

        case "setExpanded":
            if let exp = body["expanded"] as? Bool {
                expanded = exp
                if exp && prefs.edgePeek != nil && !edgePeekRevealed {
                    setEdgePeekRevealed(true, animated: true)
                }
                applyLayout()
            }

        case "setScale":
            if let sc = body["scale"] as? Double {
                applyScale(CGFloat(sc), notifyJs: false, showHud: false)
            }

        case "setMiniMode":
            if let on = body["mini"] as? Bool {
                applyMiniMode(on, notifyJs: false)
            }

        case "focusInput":
            let active = (body["active"] as? Bool) ?? false
            setInputFocusMode(active)

        case "activateAntigravity":
            activateAntigravity()

        case "state":
            if let exp = body["expanded"] as? Bool {
                if expanded != exp {
                    expanded = exp
                    applyLayout()
                }
            }
            if let on = body["mini"] as? Bool, on != miniMode {
                applyMiniMode(on, notifyJs: false)
            }
            if let urgent = body["hasUrgentAlert"] as? Bool, urgent != hasUrgentAlert {
                hasUrgentAlert = urgent
                if prefs.edgePeek != nil && !edgePeekRevealed {
                    applyEdgePeekPosition(animated: true)
                }
            }
            if let id = body["activePetId"] as? String { activePetId = id }
            if let sc = body["scene"] as? String, !sc.isEmpty { currentScene = sc }
            if let bg = body["overlayBackdrop"] as? Bool { overlayBackdrop = bg }
            if let sub = body["showSubagents"] as? Bool { showSubagents = sub }
            if let ok = body["subagentsAvailable"] as? Bool { subagentsAvailable = ok }
            if let hc = body["hasCompanions"] as? Bool {
                if hasCompanions != hc {
                    hasCompanions = hc
                    applyLayout()
                }
            }
            if let half = body["bodyHalf"] as? Double, let core = body["coreHeight"] as? Double,
               let room = body["headroom"] as? Double, half > 0, core > 0, room >= 0,
               CGFloat(half) != bodyHalfWidth || CGFloat(core) != coreHeight || CGFloat(room) != headroom {
                bodyHalfWidth = CGFloat(half)
                coreHeight = CGFloat(core)
                headroom = CGFloat(room)
                if !possibleDrag { applyLayout() }
            }
            if let half = body["miniHalf"] as? Double, half > 0, CGFloat(half) != miniHalfWidth {
                miniHalfWidth = CGFloat(half)
                if !possibleDrag { applyLayout() }
            }
            if let rawRects = body["rects"] as? [[String: Any]] {
                let parsed: [CGRect] = rawRects.compactMap { r in
                    guard let x = r["x"] as? Double,
                          let y = r["y"] as? Double,
                          let w = r["w"] as? Double,
                          let h = r["h"] as? Double,
                          w > 4, h > 4 else { return nil }
                    return CGRect(x: x, y: y, width: w, height: h)
                }
                if !parsed.isEmpty {
                    interactiveRects = parsed
                }
            }
            if let rawPets = body["pets"] as? [[String: Any]] {
                pets = rawPets.compactMap { item in
                    guard let id = item["id"] as? String, let name = item["name"] as? String else { return nil }
                    return PetMenuItemInfo(id: id, name: name, source: (item["source"] as? String) ?? "builtin")
                }
            }
        default:
            break
        }
    }

    // -----------------------------------------------------------------------
    // Native Right-Click Context Menu (macOS SF Symbols)
    // -----------------------------------------------------------------------
    private func sfIcon(_ symbolName: String) -> NSImage? {
        if #available(macOS 11.0, *) {
            let cfg = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
            let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: nil)?
                .withSymbolConfiguration(cfg)
            img?.isTemplate = true
            return img
        }
        return nil
    }

    func petWebViewRequestContextMenu(with event: NSEvent) {
        presentContextMenu(atWindowPoint: event.locationInWindow)
    }

    func petWebViewPopulateContextMenu(_ menu: NSMenu) {
        populateContextMenu(menu)
    }

    private func presentContextMenu(atWindowPoint windowPoint: NSPoint) {
        guard panel != nil, webView != nil, !menuOpen else { return }
        menuOpen = true
        panel.ignoresMouseEvents = false

        let menu = NSMenu()
        populateContextMenu(menu)

        let viewPt = webView.convert(windowPoint, from: nil)
        menu.popUp(positioning: nil, at: viewPt, in: webView)
        menuOpen = false
    }

    private func populateContextMenu(_ menu: NSMenu) {
        menu.autoenablesItems = false

        let popItem = NSMenuItem(
            title: expanded ? t("收起会话横幅", "Collapse Banners") : t("展开会话横幅与快捷回复", "Expand Session Banners"),
            action: #selector(menuTogglePopover),
            keyEquivalent: ""
        )
        popItem.target = self
        popItem.image = sfIcon("bubble.left.and.bubble.right")
        menu.addItem(popItem)

        menu.addItem(.separator())

        let patItem = NSMenuItem(title: t("摸摸", "Pat"), action: #selector(menuPat), keyEquivalent: "")
        patItem.target = self
        patItem.image = sfIcon("heart")
        menu.addItem(patItem)

        let feedItem = NSMenuItem(title: t("投喂零食", "Drop Treat"), action: #selector(menuFeed), keyEquivalent: "")
        feedItem.target = self
        feedItem.image = sfIcon("cup.and.saucer")
        menu.addItem(feedItem)

        menu.addItem(.separator())

        let petMenuItem = NSMenuItem(title: t("切换伙伴", "Switch Companion"), action: nil, keyEquivalent: "")
        petMenuItem.image = sfIcon("pawprint")
        let petSub = NSMenu()
        for p in pets {
            let tag = p.source == "codex" ? " · Codex" : (p.source == "hatched" ? t(" · 已孵化", " · Hatched") : "")
            let mi = NSMenuItem(title: "\(p.name)\(tag)", action: #selector(menuSelectPet(_:)), keyEquivalent: "")
            mi.target = self
            mi.representedObject = p.id
            mi.state = (p.id == activePetId) ? .on : .off
            petSub.addItem(mi)
        }
        petMenuItem.submenu = petSub
        menu.addItem(petMenuItem)

        let stageMenuItem = NSMenuItem(title: t("背景舞台", "Backdrop Stage"), action: nil, keyEquivalent: "")
        stageMenuItem.image = sfIcon("photo.on.rectangle.angled") ?? sfIcon("photo")
        let stageSub = NSMenu()

        let bgToggle = NSMenuItem(
            title: t("显示迷你背景", "Show Mini Backdrop"),
            action: #selector(menuToggleOverlayBackdrop),
            keyEquivalent: ""
        )
        bgToggle.target = self
        bgToggle.state = overlayBackdrop ? .on : .off
        stageSub.addItem(bgToggle)
        stageSub.addItem(.separator())

        for (sceneKey, zhLbl, enLbl) in [
            ("minimal", "极简 Studio", "Studio"),
            ("desk", "书桌 Desk", "Desk"),
            ("garden", "樱花 Sakura", "Sakura"),
            ("night", "夜空 Night", "Night"),
        ] {
            let mi = NSMenuItem(title: t(zhLbl, enLbl), action: #selector(menuSelectScene(_:)), keyEquivalent: "")
            mi.target = self
            mi.representedObject = sceneKey
            mi.state = (currentScene == sceneKey) ? .on : .off
            stageSub.addItem(mi)
        }
        stageMenuItem.submenu = stageSub
        menu.addItem(stageMenuItem)

        let pct = Int((Double(currentScale()) * 100.0).rounded())
        let sizeMenuItem = NSMenuItem(title: t("尺寸缩放 (\(pct)%)", "Scale (\(pct)%)"), action: nil, keyEquivalent: "")
        sizeMenuItem.image = sfIcon("arrow.up.left.and.arrow.down.right")
        let sizeSub = NSMenu()

        let zoomIn = NSMenuItem(title: t("放大 (+10%)", "Zoom In (+10%)"), action: #selector(menuZoomStep(_:)), keyEquivalent: "")
        zoomIn.target = self
        zoomIn.representedObject = Double(0.10)
        zoomIn.image = sfIcon("plus.magnifyingglass")
        sizeSub.addItem(zoomIn)

        let zoomOut = NSMenuItem(title: t("缩小 (-10%)", "Zoom Out (-10%)"), action: #selector(menuZoomStep(_:)), keyEquivalent: "")
        zoomOut.target = self
        zoomOut.representedObject = Double(-0.10)
        zoomOut.image = sfIcon("minus.magnifyingglass")
        sizeSub.addItem(zoomOut)

        let zoomReset = NSMenuItem(title: t("重置为 100%", "Reset to 100%"), action: #selector(menuSetScale(_:)), keyEquivalent: "")
        zoomReset.target = self
        zoomReset.representedObject = Double(1.0)
        sizeSub.addItem(zoomReset)

        sizeSub.addItem(.separator())
        for (val, zhLbl, enLbl) in [
            (0.70, "迷你 (70%)", "Tiny (70%)"),
            (0.85, "小巧 (85%)", "Small (85%)"),
            (1.00, "标准 (100%)", "Medium (100%)"),
            (1.25, "大号 (125%)", "Large (125%)"),
            (1.55, "超大 (155%)", "XL (155%)"),
        ] {
            let mi = NSMenuItem(title: t(zhLbl, enLbl), action: #selector(menuSetScale(_:)), keyEquivalent: "")
            mi.target = self
            mi.representedObject = val
            mi.state = (abs(Double(currentScale()) - val) < 0.04) ? .on : .off
            sizeSub.addItem(mi)
        }
        sizeMenuItem.submenu = sizeSub
        menu.addItem(sizeMenuItem)

        let miniItem = NSMenuItem(
            title: miniMode ? t("退出迷你胶囊  ⌃⌥M", "Exit Mini Capsule  ⌃⌥M") : t("迷你胶囊模式  ⌃⌥M", "Mini Capsule Mode  ⌃⌥M"),
            action: #selector(menuToggleMiniMode),
            keyEquivalent: ""
        )
        miniItem.target = self
        miniItem.image = sfIcon("capsule")
        miniItem.state = miniMode ? .on : .off
        menu.addItem(miniItem)

        let peekMenuItem = NSMenuItem(title: t("贴边偷看", "Edge Peek"), action: nil, keyEquivalent: "")
        peekMenuItem.image = sfIcon("sidebar.right")
        let peekSub = NSMenu()
        for (sideOpt, zhLbl, enLbl) in [
            ("", "自由悬浮（关闭贴边）", "Off (Free Floating)"),
            ("right", "贴右侧屏幕边缘偷看", "Dock to Right Edge"),
            ("left", "贴左侧屏幕边缘偷看", "Dock to Left Edge"),
        ] {
            let mi = NSMenuItem(title: t(zhLbl, enLbl), action: #selector(menuSetEdgePeek(_:)), keyEquivalent: "")
            mi.target = self
            mi.representedObject = sideOpt
            mi.state = ((prefs.edgePeek ?? "") == sideOpt) ? .on : .off
            peekSub.addItem(mi)
        }
        peekMenuItem.submenu = peekSub
        menu.addItem(peekMenuItem)

        let modeMenuItem = NSMenuItem(title: t("窗口与快捷键", "Window & Hotkeys"), action: nil, keyEquivalent: "")
        modeMenuItem.image = sfIcon("macwindow")
        let modeSub = NSMenu()

        let deskItem = NSMenuItem(title: t("全桌面常驻置顶（跨桌面可见）", "Always On Top (All Spaces)"), action: #selector(menuSetAttach(_:)), keyEquivalent: "")
        deskItem.target = self
        deskItem.representedObject = "desktop"
        deskItem.state = (prefs.attachMode == "desktop") ? .on : .off
        modeSub.addItem(deskItem)

        let attachItem = NSMenuItem(title: t("仅贴附 Antigravity 窗口", "Follow Antigravity Window Only"), action: #selector(menuSetAttach(_:)), keyEquivalent: "")
        attachItem.target = self
        attachItem.representedObject = "antigravity"
        attachItem.state = (prefs.attachMode == "antigravity") ? .on : .off
        modeSub.addItem(attachItem)

        modeSub.addItem(.separator())
        let fsItem = NSMenuItem(
            title: t("全屏应用 / 游戏时自动隐藏", "Auto-Hide in Fullscreen Apps"),
            action: #selector(menuToggleFullscreenHide),
            keyEquivalent: ""
        )
        fsItem.target = self
        fsItem.state = (prefs.hideInFullscreen != false) ? .on : .off
        modeSub.addItem(fsItem)

        let hkItem = NSMenuItem(
            title: t("全局快捷键（⌃⌥P 显隐 · ⌃⌥K 输入 · ⌃⌥M 胶囊）", "Global Hotkeys (⌃⌥P Hide · ⌃⌥K Compose · ⌃⌥M Mini)"),
            action: #selector(menuToggleHotkeys),
            keyEquivalent: ""
        )
        hkItem.target = self
        hkItem.state = (prefs.hotkeysEnabled != false) ? .on : .off
        modeSub.addItem(hkItem)

        modeSub.addItem(.separator())
        let resetItem = NSMenuItem(title: t("复位至右下角", "Reset to Bottom-Right"), action: #selector(menuResetPosition), keyEquivalent: "")
        resetItem.target = self
        modeSub.addItem(resetItem)

        modeMenuItem.submenu = modeSub
        menu.addItem(modeMenuItem)

        let subItem = NSMenuItem(title: t("显示子 Agent 伴宠", "Show Subagent Companions"), action: #selector(menuToggleSubagents), keyEquivalent: "")
        subItem.target = self
        subItem.image = sfIcon("person.2")
        subItem.state = showSubagents ? .on : .off
        subItem.isEnabled = subagentsAvailable
        menu.addItem(subItem)

        menu.addItem(.separator())

        let hideItem = NSMenuItem(
            title: t("隐藏悬浮宠  ⌃⌥P", "Hide Pet  ⌃⌥P"),
            action: #selector(menuHide),
            keyEquivalent: ""
        )
        hideItem.target = self
        hideItem.image = sfIcon("eye.slash")
        menu.addItem(hideItem)

        let closeItem = NSMenuItem(title: t("关闭悬浮宠", "Quit Floating Pet"), action: #selector(menuQuit), keyEquivalent: "")
        closeItem.target = self
        closeItem.image = sfIcon("xmark.circle")
        menu.addItem(closeItem)
    }

    @objc private func menuTogglePopover() {
        webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.togglePopover()", completionHandler: nil)
    }

    @objc private func menuPat() {
        webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.pat()", completionHandler: nil)
    }

    @objc private func menuFeed() {
        webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.feed()", completionHandler: nil)
    }

    @objc private func menuSelectPet(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        if let json = try? JSONSerialization.data(withJSONObject: [id]),
           let arr = String(data: json, encoding: .utf8) {
            webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.selectPet((\(arr))[0])", completionHandler: nil)
        }
    }

    @objc private func menuSetScale(_ sender: NSMenuItem) {
        guard let val = sender.representedObject as? Double else { return }
        applyScale(CGFloat(val), notifyJs: true, showHud: true)
    }

    @objc private func menuZoomStep(_ sender: NSMenuItem) {
        guard let delta = sender.representedObject as? Double else { return }
        applyScale(currentScale() + CGFloat(delta), notifyJs: true, showHud: true)
    }

    @objc private func menuToggleMiniMode() {
        applyMiniMode(!miniMode, notifyJs: true)
    }

    @objc private func menuSetEdgePeek(_ sender: NSMenuItem) {
        let side = (sender.representedObject as? String) ?? ""
        setEdgePeekDock(side.isEmpty ? nil : side)
    }

    @objc private func menuToggleFullscreenHide() {
        let next = !(prefs.hideInFullscreen != false)
        prefs.hideInFullscreen = next
        savePrefs()
        if !next && fullscreenHidden {
            fullscreenHidden = false
            if !userHidden && !panel.isVisible {
                panel.orderFrontRegardless()
            }
        }
    }

    @objc private func menuToggleHotkeys() {
        let next = !(prefs.hotkeysEnabled != false)
        prefs.hotkeysEnabled = next
        savePrefs()
        if next {
            registerGlobalHotKeys()
        } else {
            unregisterGlobalHotKeys()
        }
    }

    @objc private func menuSetAttach(_ sender: NSMenuItem) {
        guard let mode = sender.representedObject as? String else { return }
        prefs.prefsVersion = 2
        prefs.attachMode = mode
        if mode == "antigravity" && prefs.edgePeek != nil {
            prefs.edgePeek = nil
            edgePeekRevealed = true
            pushEdgePeekToJs()
        }
        if mode == "desktop" {
            if let scr = homeScreen { home = clampedHome(home, on: scr) }
            saveHome()
        }
        savePrefs()
        tickWindowAnchor()
        if mode == "desktop" {
            panel.orderFrontRegardless()
        }
    }

    @objc private func menuResetPosition() {
        prefs.edgePeek = nil
        edgePeekRevealed = true
        pushEdgePeekToJs()
        prefs.offsetFromRight = 36
        prefs.offsetFromBottom = 14
        if prefs.attachMode == "desktop" {
            home = bottomRightHome()
            saveHome()
            panel.orderFrontRegardless()
        }
        savePrefs()
        tickWindowAnchor()
    }

    @objc private func menuToggleOverlayBackdrop() {
        let next = !overlayBackdrop
        overlayBackdrop = next
        webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.toggleOverlayBackdrop(\(next ? "true" : "false"))", completionHandler: nil)
    }

    @objc private func menuSelectScene(_ sender: NSMenuItem) {
        guard let sceneKey = sender.representedObject as? String else { return }
        currentScene = sceneKey
        let autoEnable = !overlayBackdrop
        if autoEnable { overlayBackdrop = true }
        if let json = try? JSONSerialization.data(withJSONObject: [sceneKey]),
           let arrStr = String(data: json, encoding: .utf8) {
            let js = "window.__petOverlay && window.__petOverlay.setScene(\(arrStr)[0], \(autoEnable ? "true" : "false"))"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    @objc private func menuToggleSubagents() {
        let next = !showSubagents
        showSubagents = next
        webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.toggleSubagents(\(next ? "true" : "false"))", completionHandler: nil)
        applyLayout()
    }

    @objc private func menuHide() {
        hidePet()
    }

    @objc private func menuQuit() {
        removeHiddenStatusItem()
        exit(10) // tells the sidecar the user quit, so it does not auto-start the pet next time
    }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------
var argUrl = ""
var argDataDir = NSHomeDirectory() + "/.gemini/antigravity/sidecar_data/agy-pet/pet/data"
var argParentPid: Int32 = 0
var argLang = Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") == true ? "zh" : "en"

let args = CommandLine.arguments
var idx = 1
while idx < args.count {
    let a = args[idx]
    if a == "--url", idx + 1 < args.count { argUrl = args[idx + 1]; idx += 2; continue }
    if a == "--data-dir", idx + 1 < args.count { argDataDir = args[idx + 1]; idx += 2; continue }
    if a == "--parent-pid", idx + 1 < args.count { argParentPid = Int32(args[idx + 1]) ?? 0; idx += 2; continue }
    if a == "--lang", idx + 1 < args.count { argLang = args[idx + 1]; idx += 2; continue }
    idx += 1
}

guard let launchURL = URLComponents(string: argUrl),
      launchURL.scheme == "http", launchURL.host == "127.0.0.1",
      let trustedPort = launchURL.port, (1...65535).contains(trustedPort),
      launchURL.user == nil, launchURL.password == nil,
      launchURL.path == "/", launchURL.fragment == nil,
      launchURL.queryItems?.contains(where: { $0.name == "token" }) != true,
      let authToken = readLine(), authToken.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
    fputs("Invalid local overlay URL or missing stdin authentication token.\n", stderr)
    exit(2)
}

let app = NSApplication.shared
let delegate = PetOverlayApp(
    baseUrl: argUrl,
    authToken: authToken,
    trustedPort: trustedPort,
    dataDir: argDataDir,
    parentPid: argParentPid,
    isChinese: argLang.lowercased().hasPrefix("zh")
)
app.delegate = delegate
app.run()
