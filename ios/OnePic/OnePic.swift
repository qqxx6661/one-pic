import SwiftUI
import WebKit

@main
struct OnePicApp:App {
    var body:some Scene {WindowGroup { Home() }}
}

struct Home:View {
    @State var address = UserDefaults.standard.string(forKey:"origin") ?? ""
    func connect(_ url:URL) {
        UserDefaults.standard.set(url.absoluteString, forKey:"origin")
        server=url
    }
    @State var server: URL?
    @State var warning=false
    @State var message=""
    @State var web:WKWebView?
    @State var connection:Connection?
    var body:some View {
        NavigationStack {
            if let server {
                Browser(server:server,web:$web,problem:$message)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement:.topBarLeading){
                            Button("断开"){web?.stopLoading();web=nil;connection=nil;self.server=nil}
                        }
                        ToolbarItem(placement:.principal){Text("One Pic.").font(.system(size:19,weight:.bold,design:.serif)).italic()}
                        ToolbarItem(placement:.topBarTrailing) {
                            Button("上传相册",systemImage:"square.and.arrow.up"){
                                Task { @MainActor in
                                    guard let web else {return}
                                    let cookies=await web.configuration.websiteDataStore.httpCookieStore.allCookies()
                                    guard self.web === web, self.server == server else {return}
                                    guard let token=cookies.first(where:{$0.name=="onepic" && $0.domain==server.host}) else {
                                        message="请先在图库里登录，再选择相册。";return
                                    }
                                    connection=Connection(server,token.value)
                                }
                            }
                        }
                    }.sheet(item:$connection,onDismiss:{web?.reload()}) { api in
                        ImportSheet(api:api)
                    }
            }else{
                ScrollView {
                    VStack(alignment:.leading,spacing:24) {
                        Text("One Pic.").font(.system(size:48,weight:.bold,design:.serif)).italic()
                        Text("连接家里的图库").font(.title2.bold())
                        Text("输入你在同一 Wi-Fi 下使用的 NAS 网址和端口。设备只记住地址，断开后需重新登录。").foregroundStyle(.secondary)
                        TextField("http://192.168.1.20:4173",text:$address)
                            .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never)
                            .autocorrectionDisabled().textFieldStyle(.roundedBorder)
                        Button("连接图库"){
                            guard let url=localServer(address) else {message="请填写私网 IPv4 或 .local 主机地址和端口，不要附加路径。";return}
                            if url.scheme=="http"{warning=true}else{connect(url)}
                        }.buttonStyle(.borderedProminent).controlSize(.large)
                        Label("只有你主动选择并确认上传，才会把手机原件发送到所选图库。",systemImage:"hand.raised").font(.footnote).foregroundStyle(.secondary)
                    }.padding(28).padding(.top,52)
                }
            }
        }
        .tint(Color(red:0.73,green:0.30,blue:0.17))
        .alert("连接未加密",isPresented:$warning){
            Button("取消",role:.cancel){}
            Button("我信任此局域网"){if let url=localServer(address){connect(url)}}
        }message:{Text("HTTP 无法保护登录信息和媒体。优先使用 HTTPS，请只在可信家庭网络中继续。")}
        .alert("One Pic",isPresented:Binding(get:{!message.isEmpty},set:{if !$0{message=""}})){
            Button("知道了"){message=""}
        }message:{Text(message)}
    }
}

struct Browser:UIViewRepresentable {
    let server:URL
    @Binding var web:WKWebView?
    @Binding var problem:String
    func makeCoordinator()->Coordinator { Coordinator(self) }
    func makeUIView(context:Context)->WKWebView {
        let c=WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.allowsInlineMediaPlayback=true
        let view=WKWebView(frame:.zero,configuration:c)
        view.navigationDelegate=context.coordinator
        view.uiDelegate=context.coordinator
        view.load(URLRequest(url:server))
        DispatchQueue.main.async { self.web=view }
        return view
    }
    func updateUIView(_ view:WKWebView,context:Context){}
    class Coordinator:NSObject,WKNavigationDelegate,WKUIDelegate {
        let parent:Browser
        init(_ parent:Browser){self.parent=parent}
        func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void){
            let s=parent.server
            guard let url=action.request.url,url.scheme==s.scheme,url.host==s.host,url.port==s.port else {decisionHandler(.cancel);return}
            decisionHandler(.allow)
        }
        func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error){
            if (error as NSError).code != NSURLErrorCancelled {parent.problem="无法连接。请检查家庭 Wi-Fi、本地网络权限、网址和端口。"}
        }
        func webView(_ webView:WKWebView,runJavaScriptConfirmPanelWithMessage message:String,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping (Bool)->Void){
            guard let root=webView.window?.rootViewController,root.presentedViewController==nil else {completionHandler(false);return}
            let alert=UIAlertController(title:"One Pic",message:message,preferredStyle:.alert)
            alert.addAction(UIAlertAction(title:"取消",style:.cancel){_ in completionHandler(false)})
            alert.addAction(UIAlertAction(title:"确认",style:.default){_ in completionHandler(true)})
            root.present(alert,animated:true)
        }
    }
}
