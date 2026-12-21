// Compiled only for the separate CI fixture app. It has its own sandbox.
import AppKit
import AVKit
import WebKit

@MainActor
func exerciseWindow(_ web: WKWebView, player: AVPlayerView) async {
    func waitFor(_ expression: String) async throws {
        for _ in 0..<70 {
            if (try? await web.evaluateJavaScript(expression)) as? Bool == true { return }
            try await Task.sleep(nanoseconds: 180_000_000)
        }
        print("Timed out:", expression)
        print("WebKit state", web.url as Any, web.isLoading, web.estimatedProgress, web.frame)
        do {
            let body = try await web.evaluateJavaScript("JSON.stringify([document.readyState,document.body?.innerText.slice(0,500),document.title])")
            print("Page:", body ?? "Unavailable")
        } catch { print("Script error:", error) }
        throw LibraryError.invalid
    }
    func run(_ expression: String) async throws {
        _ = try await web.evaluateJavaScript("(() => { \(expression); return true })()")
    }
    do {
        if CommandLine.arguments.contains("seed") {
            try await waitFor("!!document.querySelector('.macFolders')")
            try await run("document.querySelector('.macFolders .primary').click()")
            try await waitFor("document.querySelectorAll('.openTile img').length === 2 && [...document.querySelectorAll('.openTile img')].every(i => i.naturalWidth > 0)")
            try await run("document.querySelector('.openTile[aria-label=\"pic.webp\"]').click()")
            try await waitFor("document.querySelector('.stage img')?.naturalWidth > 0")
            try await run("document.querySelector('.viewActions button[title=收藏]').click()")
            try await waitFor("!!document.querySelector('.viewActions button[title=取消收藏]')")
            try await run("document.querySelector('.viewActions button[title=添加到相册]').click()")
            try await waitFor("!!document.querySelector('input[placeholder=新相册名称]')")
            try await run("""
                const field = document.querySelector('input[placeholder=新相册名称]');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '山间徒步');
                field.dispatchEvent(new Event('input', {bubbles: true}));
                """)
            try await waitFor("!!document.querySelector('form .field + button.primary:enabled')")
            try await run("document.querySelector('form .field + button.primary').click()")
            try await waitFor("!document.querySelector('input[placeholder=新相册名称]')")
            try await run("document.querySelector('.viewer button[aria-label=返回]').click()")
            try await run("document.querySelector('.openTile[aria-label=\"clip.mp4\"]').click()")
            try await waitFor("!!document.querySelector('.macPlay')")
            try await run("document.querySelector('.macPlay').click()")
            for _ in 0..<50 {
                if player.player?.currentItem?.status == .readyToPlay { break }
                try await Task.sleep(nanoseconds: 150_000_000)
            }
            guard player.player?.currentItem?.status == .readyToPlay else { throw LibraryError.missing }
            player.window?.close()
            try await Task.sleep(nanoseconds: 1_200_000_000)
            print("PASS sandboxed WebKit, folder bridge, photo and movie previews, native playback")
            exit(0)
        }
        try await waitFor("document.querySelectorAll('.openTile').length === 2 && !!document.querySelector('.like.liked')")
        try await run("document.querySelector('nav button[aria-label=相册]').click()")
        try await waitFor("document.querySelector('.album h3')?.textContent === '山间徒步' && document.querySelector('.album small')?.textContent === '1 项'")
        try await run("document.querySelector('nav button[aria-label=图库文件夹]').click()")
        try await waitFor("!!document.querySelector('.macFolders .folderSource')")
        try await run("document.querySelector('.folderSource button:last-child').click()")
        try await waitFor("!!document.querySelector('.folderSource .danger')")
        try await run("document.querySelector('.folderSource .danger').click()")
        try await waitFor("!!document.querySelector('.macStart')")
        print("PASS relaunch, folder bookmark, favorites, album and removal")
        exit(0)
    } catch {
        print("Mac smoke test failed:", error)
        exit(1)
    }
}
