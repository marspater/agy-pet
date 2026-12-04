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
    private var dragStartOrigin: NSPoint = .zero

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
            let maxH = (NSScreen.main?.visibleFrame.height ?? 900) - 52
            let w = max(348, (316.0 * max(1.0, sc * 0.94)).rounded())
            let h = min(maxH, max(490, (382.0 + stageH).rounded()))
            return NSSize(width: w, height: h)
        }
        let baseW = max(276, (316.0 * (0.78 + 0.22 * sc)).rounded())
        let baseH = max(246, (140.0 + stageH).rounded())
        let extraW: CGFloat = (showSubagents && hasCompanions) ? (74.0 * sc).rounded() : 0
        return NSSize(width: baseW + extraW, height: baseH)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        let initSize = targetPanelSize()
        let startOrigin = computeInitialOrigin(size: initSize)

        panel = FloatingPetPanel(
            contentRect: NSRect(origin: startOrigin, size: initSize),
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

        webView = TransparentPetWebView(frame: NSRect(origin: .zero, size: initSize), configuration: config)
        webView.navigationDelegate = self
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }
        webView.menuDelegate = self
        panel.contentView = webView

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

        if prefs.attachMode == "desktop", let side = prefs.edgePeek {
            let tucked = edgePeekOrigin(for: side, size: initSize, revealed: false)
            panel.setFrameOrigin(tucked)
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
            let pt = NSEvent.mouseLocation
            if !self.panel.frame.contains(pt) {
                self.webView.evaluateJavaScript("window.__petOverlay && window.__petOverlay.collapsePopover()", completionHandler: nil)
            }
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
        applyDesiredSizeIfNeeded()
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
        applyDesiredSizeIfNeeded()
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
    private func activeScreen(for rect: NSRect) -> NSScreen {
        let mid = NSPoint(x: rect.midX, y: rect.midY)
        return NSScreen.screens.first(where: { $0.frame.contains(mid) })
            ?? NSScreen.screens.first(where: { $0.frame.intersects(rect) })
            ?? NSScreen.main
            ?? NSScreen.screens[0]
    }

    private func edgePeekVisibleStrip() -> CGFloat {
        if miniMode { return 48 }
        let sc = currentScale()
        let base: CGFloat = hasUrgentAlert ? 96 : 84
        return (base * min(1.35, max(0.75, sc))).rounded()
    }

    private func edgePeekOrigin(for side: String, size: NSSize, revealed: Bool) -> NSPoint {
        let cur = panel?.frame ?? NSRect(x: prefs.desktopX ?? 0, y: prefs.desktopY ?? 80, width: size.width, height: size.height)
        let scr = activeScreen(for: cur)
        let vf = scr.visibleFrame
        let y = min(max(cur.origin.y, vf.minY + 10), max(vf.minY + 10, vf.maxY - size.height - 10))
        let x: CGFloat
        if revealed {
            x = (side == "left") ? (vf.minX + 10) : (vf.maxX - size.width - 10)
        } else {
            let visibleStrip = edgePeekVisibleStrip()
            x = (side == "left") ? (vf.minX - size.width + visibleStrip) : (vf.maxX - visibleStrip)
        }
        return NSPoint(x: x.rounded(), y: y.rounded())
    }

    private func pushEdgePeekToJs() {
        let side = prefs.edgePeek ?? ""
        let rev = edgePeekRevealed ? "true" : "false"
        let strip = Int(edgePeekVisibleStrip().rounded())
        webView?.evaluateJavaScript("window.__petOverlay && window.__petOverlay.setEdgePeek('\(side)', \(rev), \(strip))", completionHandler: nil)
    }

    private func applyEdgePeekPosition(animated: Bool) {
        guard prefs.attachMode == "desktop", let side = prefs.edgePeek, panel != nil else { return }
        let target = edgePeekOrigin(for: side, size: panel.frame.size, revealed: edgePeekRevealed)
        if animated {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = edgePeekRevealed ? 0.22 : 0.26
                ctx.timingFunction = CAMediaTimingFunction(name: edgePeekRevealed ? .easeOut : .easeInEaseOut)
                panel.animator().setFrameOrigin(target)
            }
        } else {
            panel.setFrameOrigin(target)
        }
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
        prefs.edgePeek = side
        if side != nil {
            prefs.attachMode = "desktop"
            edgePeekRevealed = false
            edgePeekTuckGraceUntil = Date().addingTimeInterval(0.75)
            savePrefs()
            applyEdgePeekPosition(animated: true)
            prefs.desktopY = Double(panel.frame.origin.y)
            savePrefs()
        } else {
            edgePeekRevealed = true
            let scr = activeScreen(for: panel.frame)
            let vf = scr.visibleFrame
            var nx = panel.frame.origin.x
            if nx < vf.minX + 14 { nx = vf.minX + 14 }
            if nx + panel.frame.width > vf.maxX - 14 { nx = vf.maxX - panel.frame.width - 14 }
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.22
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().setFrameOrigin(NSPoint(x: nx.rounded(), y: panel.frame.origin.y))
            }
            prefs.desktopX = Double(nx.rounded())
            prefs.desktopY = Double(panel.frame.origin.y)
            savePrefs()
            pushEdgePeekToJs()
        }
    }

    @objc private func handleActiveSpaceChanged() {
        let reinforce = { [weak self] in
            guard let self = self, self.panel != nil, !self.userHidden else { return }
            self.panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            self.panel.level = .statusBar
            if self.prefs.attachMode == "desktop" {
                self.ensureOnScreen()
                self.panel.orderFrontRegardless()
            } else {
                self.tickWindowAnchor()
            }
        }
        reinforce()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16, execute: reinforce)
    }

    @objc private func handleScreenParametersChanged() {
        guard !userHidden else { return }
        if prefs.attachMode == "desktop" {
            ensureOnScreen()
            panel.orderFrontRegardless()
        } else {
            tickWindowAnchor()
        }
    }

    // -----------------------------------------------------------------------
    // Activate Antigravity Window & Focus Management for Chinese Pinyin IME
    // -----------------------------------------------------------------------
    private func activateAntigravity() {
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
                panel.setFrameOrigin(NSPoint(x: dragStartOrigin.x + dx, y: dragStartOrigin.y + dy))
            }
        } else if event.type == .leftMouseUp {
            let wasDragging = isDragging
            possibleDrag = false
            isDragging = false
            dragNotifiedJs = false
            if wasDragging {
                persistDraggedPosition()
            }
        }
    }

    private func persistDraggedPosition() {
        var frame = panel.frame
        if prefs.attachMode == "antigravity", let agy = lastAgyFrame ?? findAntigravityWindowState()?.frame {
            prefs.offsetFromRight = Double(agy.maxX - frame.maxX)
            prefs.offsetFromBottom = Double(frame.minY - agy.minY)
        } else {
            let scr = activeScreen(for: frame)
            let vf = scr.visibleFrame
            // Pushing clearly past left or right screen wall activates Edge-Docking Peek ("偷看")!
            if frame.minX < vf.minX - 28 {
                prefs.edgePeek = "left"
                edgePeekRevealed = false
                prefs.desktopY = Double(frame.origin.y)
                savePrefs()
                applyEdgePeekPosition(animated: true)
                return
            } else if frame.maxX > vf.maxX + 28 {
                prefs.edgePeek = "right"
                edgePeekRevealed = false
                prefs.desktopY = Double(frame.origin.y)
                savePrefs()
                applyEdgePeekPosition(animated: true)
                return
            }

            // Dragging back onto the screen naturally undocks Edge Peek
            if prefs.edgePeek != nil {
                prefs.edgePeek = nil
                edgePeekRevealed = true
                pushEdgePeekToJs()
            }

            // Gentle screen-edge magnetic snapping (within 26px of visible screen margins)
            let margin: CGFloat = 14
            let snapThreshold: CGFloat = 26
            if abs(frame.minX - vf.minX) < snapThreshold {
                frame.origin.x = vf.minX + margin
            } else if abs(vf.maxX - frame.maxX) < snapThreshold {
                frame.origin.x = vf.maxX - frame.width - margin
            }
            if abs(frame.minY - vf.minY) < snapThreshold {
                frame.origin.y = vf.minY + margin
            }
            panel.setFrameOrigin(frame.origin)
            prefs.desktopX = Double(frame.origin.x)
            prefs.desktopY = Double(frame.origin.y)
        }
        savePrefs()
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

        let petRect = panel?.frame ?? NSRect(
            x: frame.maxX - 250,
            y: frame.minY + 14,
            width: 236,
            height: 258
        )
        // Check occlusion at bottom-center (where the pet stands)
        let anchorPt = NSPoint(x: petRect.midX, y: petRect.minY + 90)
        let occluded = windowsAbove.contains { $0.contains(anchorPt) }
        return (frame, occluded)
    }

    private func isPointOnAnyScreen(_ pt: NSPoint) -> Bool {
        NSScreen.screens.contains { $0.frame.contains(pt) }
    }

    private func defaultDesktopOrigin(size: NSSize) -> NSPoint {
        if let st = findAntigravityWindowState() {
            lastAgyFrame = st.frame
            let raw = NSRect(
                x: st.frame.maxX - size.width - CGFloat(prefs.offsetFromRight),
                y: st.frame.minY + CGFloat(prefs.offsetFromBottom),
                width: size.width,
                height: size.height
            )
            return clampHorizontallyToScreen(raw).origin
        }
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        return NSPoint(x: screen.maxX - size.width - 28, y: screen.minY + 18)
    }

    private func computeInitialOrigin(size: NSSize) -> NSPoint {
        if prefs.attachMode == "desktop" {
            if let dx = prefs.desktopX, let dy = prefs.desktopY {
                let anchor = NSPoint(x: CGFloat(dx) + size.width / 2, y: CGFloat(dy) + 40)
                if isPointOnAnyScreen(anchor) {
                    return NSPoint(x: dx, y: dy)
                }
            }
            return defaultDesktopOrigin(size: size)
        }
        return defaultDesktopOrigin(size: size)
    }

    private func ensureOnScreen() {
        guard panel != nil else { return }
        if prefs.attachMode == "desktop", let side = prefs.edgePeek {
            let target = edgePeekOrigin(for: side, size: panel.frame.size, revealed: edgePeekRevealed)
            if abs(panel.frame.origin.x - target.x) > 2 || abs(panel.frame.origin.y - target.y) > 2 {
                panel.setFrameOrigin(target)
            }
            return
        }
        let frame = panel.frame
        let anchor = NSPoint(x: frame.midX, y: frame.minY + 40)
        if !isPointOnAnyScreen(anchor) {
            let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
            let safeOrigin = NSPoint(x: screen.maxX - frame.width - 28, y: screen.minY + 18)
            panel.setFrameOrigin(safeOrigin)
        }
    }

    private func clampHorizontallyToScreen(_ rect: NSRect) -> NSRect {
        let mid = NSPoint(x: rect.midX, y: rect.minY + 40)
        guard let scr = NSScreen.screens.first(where: { $0.frame.contains(mid) }) ?? NSScreen.main else {
            return rect
        }
        let vf = scr.visibleFrame
        var nx = rect.origin.x
        if nx < vf.minX + 6 { nx = vf.minX + 6 }
        if nx + rect.width > vf.maxX - 6 { nx = vf.maxX - rect.width - 6 }
        return NSRect(x: nx, y: rect.origin.y, width: rect.width, height: rect.height)
    }

    private func applyDesiredSizeIfNeeded() {
        guard panel != nil else { return }
        let desired = targetPanelSize()
        let old = panel.frame
        if abs(old.width - desired.width) > 1 || abs(old.height - desired.height) > 1 {
            let nextRect: NSRect
            if prefs.attachMode == "desktop", let side = prefs.edgePeek {
                let origin = edgePeekOrigin(for: side, size: desired, revealed: edgePeekRevealed)
                nextRect = NSRect(origin: origin, size: desired)
            } else {
                // Keep bottom-center (pet feet!) locked at the exact same pixel when expanding/zooming!
                nextRect = clampHorizontallyToScreen(NSRect(
                    x: old.midX - desired.width / 2,
                    y: old.minY,
                    width: desired.width,
                    height: desired.height
                ))
            }
            resizeGraceUntil = Date().addingTimeInterval(0.32)
            panel.setFrame(nextRect, display: true)
            if prefs.attachMode == "desktop", prefs.edgePeek != nil {
                pushEdgePeekToJs()
            }
            let syncJs = "window.__petOverlay && window.__petOverlay.syncBounds && window.__petOverlay.syncBounds()"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
                self?.webView.evaluateJavaScript(syncJs, completionHandler: nil)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) { [weak self] in
                self?.webView.evaluateJavaScript(syncJs, completionHandler: nil)
            }
        }
    }

    private func isOtherAppFullscreen() -> Bool {
        guard let front = NSWorkspace.shared.frontmostApplication else { return false }
        let frontPid = front.processIdentifier
        if frontPid == ProcessInfo.processInfo.processIdentifier { return false }
        let frontName = front.localizedName ?? ""
        if frontName == "Antigravity" || frontName == "Finder" || frontName == "Dock" { return false }

        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return false
        }
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return false }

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
            for scr in screens {
                if cgRect.width >= scr.frame.width - 2 && cgRect.height >= scr.frame.height - 2 {
                    return true
                }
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

        applyDesiredSizeIfNeeded()

        if prefs.attachMode == "desktop" {
            ensureOnScreen()
            if !panel.isVisible {
                panel.orderFrontRegardless()
            }
            return
        }

        if let st = findAntigravityWindowState() {
            lastAgyFrame = st.frame
            if !expanded {
                let rawOrigin = NSPoint(
                    x: st.frame.maxX - panel.frame.width - CGFloat(prefs.offsetFromRight),
                    y: st.frame.minY + CGFloat(prefs.offsetFromBottom)
                )
                let clamped = clampHorizontallyToScreen(NSRect(origin: rawOrigin, size: panel.frame.size))
                if abs(panel.frame.origin.x - clamped.origin.x) > 1.5 || abs(panel.frame.origin.y - clamped.origin.y) > 1.5 {
                    panel.setFrameOrigin(clamped.origin)
                }
            }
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

        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        let localX = mouse.x - frame.minX
        let localY = frame.maxY - mouse.y // CSS top-left coordinates

        // Edge-Docking Peek hover-to-slide-out & auto-tuck
        let tuckedStageBand: NSRect = {
            if miniMode { return frame.insetBy(dx: -8, dy: -6) }
            let bandH = min(frame.height, (56.0 + 166.0 * currentScale()).rounded())
            return NSRect(x: frame.minX - 6, y: frame.minY - 4, width: frame.width + 12, height: bandH + 10)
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
            possibleDrag = true
            isDragging = false
            dragNotifiedJs = false
            dragStartMouse = NSEvent.mouseLocation
            dragStartOrigin = panel.frame.origin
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
                applyDesiredSizeIfNeeded()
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
                    applyDesiredSizeIfNeeded()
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
            if let hc = body["hasCompanions"] as? Bool {
                if hasCompanions != hc {
                    hasCompanions = hc
                    applyDesiredSizeIfNeeded()
                }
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
            prefs.desktopX = Double(panel.frame.origin.x)
            prefs.desktopY = Double(panel.frame.origin.y)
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
            let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
            let origin = NSPoint(x: screen.maxX - panel.frame.width - 28, y: screen.minY + 18)
            prefs.desktopX = Double(origin.x)
            prefs.desktopY = Double(origin.y)
            panel.setFrameOrigin(origin)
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
        applyDesiredSizeIfNeeded()
    }

    @objc private func menuHide() {
        hidePet()
    }

    @objc private func menuQuit() {
        NSApp.terminate(nil)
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
