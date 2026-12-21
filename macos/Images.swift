import AppKit
import AVFoundation
import ImageIO
import WebKit

enum Images {
    // A movie may contain links to other local files or remote tracks.
    static func localMovie(_ url: URL) -> AVURLAsset {
        AVURLAsset(url: url, options: [
            AVURLAssetReferenceRestrictionsKey: NSNumber(value: AVAssetReferenceRestrictions.forbidAll.rawValue)
        ])
    }

    // Decode directly to a bounded pixel size. Keep images out of the JS message channel.
    static func jpeg(_ asset: Asset, pixels: Int) throws -> Data {
        let fd = try asset.openFile()
        defer { try? fd.close() }
        let bitmap: CGImage
        if asset.video {
            let generator = AVAssetImageGenerator(asset: localMovie(asset.file))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: CGFloat(pixels), height: CGFloat(pixels))
            bitmap = try generator.copyCGImage(at: .zero, actualTime: nil)
        } else {
            guard asset.bytes > 0, asset.bytes <= 64 * 1024 * 1024,
                  let bytes = try fd.read(upToCount: Int(asset.bytes)), bytes.count == asset.bytes,
                  let source = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceThumbnailMaxPixelSize: pixels,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceShouldCacheImmediately: true
                  ] as CFDictionary) else { throw LibraryError.missing }
            bitmap = image
        }
        let data = NSMutableData()
        guard let dst = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
        else { throw LibraryError.missing }
        CGImageDestinationAddImage(dst, bitmap, [kCGImageDestinationLossyCompressionQuality: 0.86] as CFDictionary)
        guard CGImageDestinationFinalize(dst) else { throw LibraryError.missing }
        return data as Data
    }
}

@MainActor
final class ImageHandler: NSObject, WKURLSchemeHandler {
    var page: (URL, Data)?
    var assets = [String: Asset]()
    private let queue = OperationQueue()
    private var pending: [ObjectIdentifier: (BlockOperation,WKURLSchemeTask)] = [:]
    private let cache = NSCache<NSString, NSData>()
    override init() {
        super.init()
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .utility
        cache.totalCostLimit = 32 * 1024 * 1024
        cache.countLimit = 300
    }
    func clear() {
        cache.removeAllObjects()
        assets.removeAll()
        let obsolete = pending
        pending.removeAll()
        for (op,task) in obsolete.values { op.cancel(); task.didFailWithError(URLError(.cancelled)) }
    }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        if let (url, html) = page, task.request.url == url {
            task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: html.count, textEncodingName: "utf-8"))
            task.didReceive(html)
            task.didFinish()
            return
        }
        guard let url = task.request.url, let kind = url.host, ["thumb","photo"].contains(kind),
              let asset = assets[url.lastPathComponent], url.query == asset.version else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let id = ObjectIdentifier(task)
        let key = url.absoluteString as NSString
        if let bytes = cache.object(forKey: key) {
            deliver(task, url: url, data: bytes as Data)
            return
        }
        let work = BlockOperation()
        work.queuePriority = kind == "photo" ? .veryHigh : .normal
        work.addExecutionBlock { [weak self, weak work] in
            guard work?.isCancelled == false else { return }
            let data = autoreleasepool { try? Images.jpeg(asset, pixels: kind == "photo" ? 3072 : 480) }
            DispatchQueue.main.async {
                guard let self, let op = self.pending[id], op.0 === work else { return }
                let task = op.1
                self.pending.removeValue(forKey: id)
                guard let data else { task.didFailWithError(URLError(.cannotDecodeContentData)); return }
                self.cache.setObject(data as NSData, forKey: url.absoluteString as NSString, cost: data.count)
                self.deliver(task, url: url, data: data)
            }
        }
        pending[id] = (work, task)
        queue.addOperation(work)
    }
    private func deliver(_ task: WKURLSchemeTask, url: URL, data: Data) {
        task.didReceive(URLResponse(url: url, mimeType: "image/jpeg", expectedContentLength: data.count, textEncodingName: nil))
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        pending.removeValue(forKey: ObjectIdentifier(task))?.0.cancel()
    }
}
