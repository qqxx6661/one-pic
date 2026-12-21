import Foundation

enum ClientError: LocalizedError {
    case reason(String)
    var errorDescription: String? {
        switch self { case .reason(let message): return message }
    }
}

// Only a user-provided LAN origin. Never accept an embedded login or server redirects.
func localServer(_ value: String) -> URL? {
    let raw = value.trimmingCharacters(in:.whitespacesAndNewlines)
    guard var c = URLComponents(string:raw.contains("://") ? raw : "http://"+raw),
          ["http","https"].contains(c.scheme?.lowercased() ?? ""),
          c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
          c.path == "/" || c.path.isEmpty, let host = c.host?.lowercased(),
          !host.hasSuffix("."), (1...65535).contains(c.port ?? 80) else { return nil }
    let parts = host.split(separator:".", omittingEmptySubsequences:false)
    let ip = parts.compactMap { UInt8($0) }
    if !host.hasSuffix(".local") {
        guard ip.count == 4, ip.map({String($0)}).joined(separator:".") == host,
              ip[0]==10 || (ip[0]==192 && ip[1]==168) || (ip[0]==172 && (16...31).contains(ip[1])) else {return nil}
    } else if parts.contains(where:{$0.isEmpty}) {return nil}
    c.scheme=c.scheme?.lowercased()
    c.host=host
    if c.port == (c.scheme == "https" ? 443 : 80) {c.port=nil}
    return c.url
}

final class Connection: NSObject, URLSessionTaskDelegate, Identifiable {
    let base: URL
    private let cookie: String
    private let session: URLSession
    init(_ base:URL,_ cookie:String) {
        self.base=base
        self.cookie=cookie
        let config=URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies=false
        config.urlCache=nil
        config.httpCookieStorage=nil
        config.timeoutIntervalForRequest=60
        session=URLSession(configuration:config)
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping (URLRequest?)->Void) {
        completionHandler(nil)
    }
    func post(_ data:[String:Any], path:String="upload", chunk:Data?=nil) async throws -> Data {
        try Task.checkCancellation()
        var request=URLRequest(url:base.appendingPathComponent("api/v1/"+path))
        request.httpMethod="POST"
        request.setValue("onepic="+cookie,forHTTPHeaderField:"Cookie")
        if let chunk {
            request.setValue("application/octet-stream",forHTTPHeaderField:"Content-Type")
            request.setValue(data["id"] as? String,forHTTPHeaderField:"X-OnePic-Upload")
            request.setValue(data["offset"] as? String,forHTTPHeaderField:"X-OnePic-Offset")
            request.httpBody=chunk
        }else{
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.httpBody=try JSONSerialization.data(withJSONObject:data)
        }
        let (body,reply)=try await session.data(for:request,delegate:self)
        let code=(reply as? HTTPURLResponse)?.statusCode
        if code==401 {throw ClientError.reason("请先登录图库")}
        guard code==200 else {
            let obj=(try? JSONSerialization.jsonObject(with:body)) as? [String:Any]
            throw ClientError.reason(obj?["error"] as? String ?? "请检查 One Pic 版本和目录权限")
        }
        return body
    }
}

struct Destination:Decodable,Identifiable {
    let id:String
    let name:String
    let base:String?
    let writable:Bool
}
struct Library:Decodable {
    let spaces:[Destination]
    let albums:[Destination]
}
