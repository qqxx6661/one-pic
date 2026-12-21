import Foundation
import WebKit

// Preview 0.1 stored the two lists in WebKit. Load only a blank document at
// that origin, without a native message handler or access to the new session.
@MainActor final class Legacy: NSObject, WKURLSchemeHandler {
    private let url = URL(string:"onepic-media://app/index.html")!
    func webView(_ webView:WKWebView,start task:WKURLSchemeTask) {
        guard task.request.url == url else { task.didFailWithError(URLError(.badURL));return }
        let html = Data("<!doctype html><title>One Pic</title>".utf8)
        task.didReceive(URLResponse(url:url,mimeType:"text/html",expectedContentLength:html.count,textEncodingName:"utf-8"))
        task.didReceive(html)
        task.didFinish()
    }
    func webView(_ webView:WKWebView,stop task:WKURLSchemeTask) {}
    func read() async -> String? {
        let settings = WKWebViewConfiguration()
        settings.setURLSchemeHandler(self,forURLScheme:"onepic-media")
        let page = WKWebView(frame:.zero,configuration:settings)
        page.load(URLRequest(url:url))
        for _ in 0..<40 {
            try? await Task.sleep(nanoseconds:100_000_000)
            if page.url == url && !page.isLoading {
                let script = """
                  JSON.stringify({favorites:JSON.parse(localStorage.getItem('onepic:mac-likes')||'[]'),
                                  albums:JSON.parse(localStorage.getItem('onepic:mac-albums')||'[]')})
                  """
                return (try? await page.evaluateJavaScript(script)) as? String
            }
        }
        return nil
    }
}
