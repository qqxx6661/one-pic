import Foundation
import CryptoKit
import Darwin

enum LibraryError: LocalizedError {
    case duplicate, unauthorized, missing, incomplete, busy, invalid
    var errorDescription: String? {
        switch self {
        case .duplicate: return "这个文件夹与已添加的范围重叠。"
        case .unauthorized: return "无法读取这个目录，请重新授权。"
        case .missing: return "目录不可用。请检查磁盘是否已连接。"
        case .incomplete: return "部分内容无法读取，请检查权限并重新扫描。"
        case .busy: return "正在处理文件夹，请稍后再试。"
        case .invalid: return "无法执行此操作。"
        }
    }
}

struct Root: Codable {
    let id: String
    var name: String
    var bookmark: Data
    // Compare the selected directory itself on reauthorization, even when paths change.
    let identity: String
    var writeGrant: Bool? = nil

    static func check(_ url: URL) throws -> String {
        let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey, .isSymbolicLinkKey,
                                                       .fileResourceIdentifierKey, .volumeUUIDStringKey])
        guard url.path != "/", values.isDirectory == true, values.isPackage != true,
              values.isSymbolicLink != true else { throw LibraryError.unauthorized }
        let st = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let inode = st[.systemFileNumber] as? NSNumber else { throw LibraryError.unauthorized }
        return (values.volumeUUIDString ?? url.standardizedFileURL.path) + ":" + inode.stringValue
    }

    static func save(_ url: URL) throws -> Data {
        try url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
                             includingResourceValuesForKeys: nil, relativeTo: nil)
    }

    func restore() throws -> (URL, Bool) {
        var stale = false
        let url = try URL(resolvingBookmarkData: bookmark, options: [.withSecurityScope, .withoutUI, .withoutMounting],
                          relativeTo: nil, bookmarkDataIsStale: &stale)
        guard url.startAccessingSecurityScopedResource() else { throw LibraryError.unauthorized }
        do {
            guard try Self.check(url) == identity else { throw LibraryError.missing }
            return (url, stale)
        } catch {
            url.stopAccessingSecurityScopedResource()
            throw error
        }
    }
}

struct Asset {
    let id: String
    let file: URL
    let relative: String
    let video: Bool
    let date: String
    let bytes: Int64
    let version: String

    static func stamp(_ s: stat) -> String {
        "\(s.st_dev)-\(s.st_ino)-\(s.st_size)-\(s.st_mtimespec.tv_sec)-\(s.st_mtimespec.tv_nsec)"
    }

    // The WebView only knows opaque IDs. Never take a path from JavaScript.
    func openFile() throws -> FileHandle {
        let fd = file.withUnsafeFileSystemRepresentation { Darwin.open($0!, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC) }
        guard fd >= 0 else { throw LibraryError.missing }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, Self.stamp(info) == version else {
            Darwin.close(fd)
            throw LibraryError.missing
        }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    var report: [String: Any] {
        ["id": id, "title": file.lastPathComponent, "video": video, "date": date,
         "bytes": bytes, "relativeName": relative, "version": version]
    }
}

enum Catalog {
    static let photos: Set<String> = ["jpg","jpeg","png","gif","webp","avif","heic","heif","tif","tiff"]
    static let movies: Set<String> = ["mp4","mov","m4v"]
    static let skip: Set<String> = ["@Recycle","@eaDir","@Recently-Snapshot","#recycle","System Volume Information"]

    static func overlaps(_ a: URL, _ b: URL) -> Bool {
        let left = a.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        let right = b.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        return left.starts(with: right) || right.starts(with: left)
    }

    static func scan(_ folder: URL, rootID: String) throws -> [Asset] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey,.isDirectoryKey,.isSymbolicLinkKey,
                                         .isAliasFileKey,.isPackageKey]
        var failed = false
        guard let walk = FileManager.default.enumerator(at: folder.resolvingSymlinksInPath(), includingPropertiesForKeys: Array(keys),
             options: [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { _,_ in failed = true; return false })
        else { throw LibraryError.missing }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        var items: [Asset] = []
        for case let file as URL in walk {
            try autoreleasepool {
                let name = file.lastPathComponent
                let v = try file.resourceValues(forKeys: keys)
                if v.isSymbolicLink == true || v.isAliasFile == true || v.isPackage == true ||
                    name.hasPrefix(".") || name.hasPrefix("$") || skip.contains(name) {
                    if v.isDirectory == true { walk.skipDescendants() }
                    return
                }
                let ext = file.pathExtension.lowercased()
                let video = movies.contains(ext)
                guard v.isRegularFile == true, video || photos.contains(ext) else { return }
                var st = stat()
                guard file.withUnsafeFileSystemRepresentation({ lstat($0!, &st) }) == 0,
                      st.st_mode & S_IFMT == S_IFREG else { throw LibraryError.incomplete }
                let relative = file.pathComponents.suffix(walk.level).joined(separator: "/")
                let key = rootID + "/" + relative + "/" + String(st.st_ino)
                let id = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
                let date = formatter.string(from: Date(timeIntervalSince1970: Double(st.st_mtimespec.tv_sec)))
                items.append(Asset(id: id, file: file, relative: relative, video: video, date: date,
                                   bytes: st.st_size, version: Asset.stamp(st)))
            }
        }
        if failed { throw LibraryError.incomplete }
        return items
    }
}
