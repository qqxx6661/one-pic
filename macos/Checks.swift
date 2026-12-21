import Foundation

@main
struct Checks {
    static func main() throws {
        let fm = FileManager.default
        let scratch = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: scratch) }
        let root = scratch.appendingPathComponent("我的相片")
        let sub = root.appendingPathComponent("2025")
        try fm.createDirectory(at: sub, withIntermediateDirectories: true)
        let photo = sub.appendingPathComponent("列车.webp")
        let movie = sub.appendingPathComponent("旅途.mp4")
        let outside = scratch.appendingPathComponent("private.webp")
        let input = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("public/demo")
        try fm.copyItem(at: input.appendingPathComponent("2.mp4"), to: movie)
        try fm.copyItem(at: input.appendingPathComponent("0.webp"), to: photo)
        try fm.copyItem(at: photo, to: outside)
        try fm.copyItem(at: photo, to: root.appendingPathComponent(".hidden.webp"))
        try fm.createSymbolicLink(at: root.appendingPathComponent("linked.webp"), withDestinationURL: outside)
        let alias = root.appendingPathComponent("link")
        try fm.createSymbolicLink(at: alias, withDestinationURL: scratch)
        precondition(Catalog.overlaps(root,sub) && Catalog.overlaps(sub,root) && !Catalog.overlaps(sub,outside))
        let items = try Catalog.scan(root, rootID: "root")
        precondition(items.count == 2 && items.filter(\.video).count == 1)
        let again = try Catalog.scan(root, rootID: "root")
        precondition(Set(items.map(\.id)) == Set(again.map(\.id)))
        for asset in items {
            precondition(asset.relative.hasPrefix("2025/"))
            let jpeg = try Images.jpeg(asset, pixels: 480)
            precondition(jpeg.prefix(2) == Data([255,216]))
        }
        try fm.removeItem(at: photo)
        try fm.createSymbolicLink(at: photo, withDestinationURL: outside)
        do {
            _ = try items.first(where: { !$0.video })!.openFile()
            fatalError("Replaced original was not rejected")
        } catch LibraryError.missing { }
        print("PASS nested scan, stable IDs, hidden files, symlinks, overlap, JPEG thumbnails, video posters")
    }
}
