import AppKit

@MainActor
final class Folders {
    private let key = "onepic.bookmarks"
    private var roots: [Root] = []
    private var access = [String: URL]()
    private var entries = [String: [Asset]]()
    private var issues = [String: String]()
    private let images: ImageHandler
    private let defaults: UserDefaults

    init(images: ImageHandler, defaults: UserDefaults = .standard) {
        self.images = images
        self.defaults = defaults
    }

    func load() async throws {
        if let data = defaults.data(forKey: key) {
            roots = try PropertyListDecoder().decode([Root].self, from: data)
        }
        for id in roots.map(\.id) { try await refresh(id) }
    }

    private func persist() throws {
        defaults.set(try PropertyListEncoder().encode(roots), forKey: key)
    }

    func refresh(_ id: String) async throws {
        guard let index = roots.firstIndex(where: { $0.id == id }) else { throw LibraryError.invalid }
        do {
            if access[id] == nil {
                let (url, stale) = try roots[index].restore()
                access[id] = url
                if stale || roots[index].name != url.lastPathComponent {
                    roots[index].name = url.lastPathComponent
                    roots[index].bookmark = try Root.save(url)
                    try persist()
                }
            }
            guard let url = access[id], try Root.check(url) == roots[index].identity else {
                throw LibraryError.missing
            }
            let items = try await Task.detached(priority: .utility) {
                try Catalog.scan(url, rootID: id)
            }.value
            guard try Root.check(url) == roots[index].identity else { throw LibraryError.missing }
            entries[id] = items
            issues.removeValue(forKey: id)
        } catch {
            #if MAC_SMOKE
            print("Folder error", error)
            #endif
            disconnect(id)
            issues[id] = (error as? LibraryError)?.errorDescription ?? "目录不可用，请检查连接或重新授权。"
        }
    }

    func attach(_ url: URL, replacing: String? = nil) async throws {
        let identity = try Root.check(url)
        if let replacing, !roots.contains(where: { $0.id == replacing && $0.identity == identity }) {
            throw LibraryError.unauthorized
        }
        guard !roots.contains(where: { $0.id != replacing && $0.identity == identity }),
              !access.contains(where: { $0.key != replacing && Catalog.overlaps($0.value, url) })
        else { throw LibraryError.duplicate }
        let root = Root(id: replacing ?? UUID().uuidString, name: url.lastPathComponent,
                        bookmark: try Root.save(url), identity: identity)
        if let i = roots.firstIndex(where: { $0.id == root.id }) {
            disconnect(root.id)
            roots[i] = root
        } else {
            roots.append(root)
        }
        try persist()
        try await refresh(root.id)
    }

    private func disconnect(_ id: String) {
        access.removeValue(forKey: id)?.stopAccessingSecurityScopedResource()
        entries.removeValue(forKey: id)
    }

    func remove(_ id: String) throws {
        guard roots.contains(where: { $0.id == id }) else { throw LibraryError.invalid }
        disconnect(id)
        issues.removeValue(forKey: id)
        roots.removeAll { $0.id == id }
        try persist()
    }

    func close() {
        images.clear()
        for id in Array(access.keys) { disconnect(id) }
    }

    func report() -> [[String: Any]] {
        images.clear()
        return roots.map { root in
            let items = entries[root.id] ?? []
            for item in items { images.assets[item.id] = item }
            return ["id": root.id, "name": root.name, "items": items.map(\.report),
                    "issue": issues[root.id] ?? ""]
        }
    }
}
