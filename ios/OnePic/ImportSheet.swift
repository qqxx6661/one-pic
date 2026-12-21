import SwiftUI
import Photos
import CryptoKit

struct Source:Identifiable {
    let id:String
    let name:String
    let album:PHAssetCollection?
    func assets()->PHFetchResult<PHAsset>{
        if let album { return PHAsset.fetchAssets(in:album,options:nil) }
        return PHAsset.fetchAssets(with:nil)
    }
}

extension Connection {
    func send(_ resource:PHAssetResource, from asset:PHAsset, space:String, album:String) async throws -> Bool {
        let local=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:local)}
        let options=PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed=false
        try await PHAssetResourceManager.default().writeData(for:resource,toFile:local,options:options)
        let input=try FileHandle(forReadingFrom:local)
        defer{try? input.close()}
        let bytes=try input.seekToEnd()
        let key=asset.localIdentifier+"-"+String(asset.modificationDate?.timeIntervalSince1970 ?? 0)
        let client=SHA256.hash(data:Data(key.utf8)).map{String(format:"%02x",$0)}.joined()
        var args:[String:Any]=["action":"start","space":space,"name":resource.originalFilename,"bytes":bytes,"client":client]
        if !album.isEmpty {args["album"]=album}
        struct Start:Decodable {let id:String;let offset:UInt64}
        struct Progress:Decodable {let offset:UInt64}
        struct Finish:Decodable {let duplicate:Bool?}
        let decoder=JSONDecoder()
        let start=try decoder.decode(Start.self,from:try await post(args))
        var offset=start.offset
        while offset<bytes {
            try Task.checkCancellation()
            try input.seek(toOffset:offset)
            guard let chunk=try input.read(upToCount:2097152), !chunk.isEmpty else {throw ClientError.reason("无法读取原件")}
            let data=try await post(["id":start.id,"offset":String(offset)],chunk:chunk)
            let next=try decoder.decode(Progress.self,from:data).offset
            guard next>offset && next<=offset+UInt64(chunk.count) else {throw ClientError.reason("传输进度不一致")}
            offset=next
        }
        let final=try await post(["action":"finish","id":start.id])
        return try decoder.decode(Finish.self,from:final).duplicate != true
    }
}

struct ImportSheet:View {
    let api:Connection
    @Environment(\.dismiss) var dismiss
    @State var library:Library?
    @State var sources:[Source]=[]
    @State var selected=""
    @State var space=""
    @State var album=""
    @State var assets:PHFetchResult<PHAsset>?
    @State var note=""
    @State var progress=""
    @State var ask=false
    @State var job:Task<Void,Never>?
    @State var stop=false
    @State var ready=false
    var body:some View {
        NavigationStack {
            Form {
                Section("目标图库") {
                    if let library {
                        Picker("图库",selection:$space) {
                            ForEach(library.spaces.filter(\.writable)){s in Text(s.name).tag(s.id)}
                        }.onChange(of:space){_,_ in album=""}
                        Picker("整理到",selection:$album) {
                            Text("待整理").tag("")
                            ForEach(library.albums.filter{$0.writable && $0.base==space}){a in Text(a.name).tag(a.id)}
                        }
                    }
                    Text(api.base.absoluteString).font(.caption)
                }.disabled(job != nil)
                if !space.isEmpty {
                    Section("手机来源") {
                        if !ready {
                            Button("选择可读取的照片与相册"){Task{await authorize()}}
                        }else{
                            Picker("从这里上传",selection:$selected) {
                                Text("请选择").tag("")
                                ForEach(sources){s in Text(s.name).tag(s.id)}
                            }.onChange(of:selected){_,id in
                                assets=sources.first(where:{$0.id==id})?.assets()
                                progress=""
                            }
                            Text("已选 \(assets?.count ?? 0) 项。可用范围由系统相册权限决定。")
                        }
                        Text("仅处理保存在手机上的原件。请保持前台运行，选择同一来源和目标可继续未完成的上传。上传后保留手机原件。").font(.footnote)
                    }.disabled(job != nil)
                }
                if let assets, assets.count>0 {
                    Section {
                        if job != nil {
                            Button("暂停"){stop=true}.disabled(stop)
                        }else{Button("确认上传范围…"){ask=true}}
                        if !progress.isEmpty{Text(progress)}
                    }
                }
                if !note.isEmpty{Text(note).foregroundStyle(.secondary)}
            }.navigationTitle("上传相册")
            .toolbar{Button("完成"){dismiss()}.disabled(job != nil)}
            .interactiveDismissDisabled(job != nil)
            .task {
                do{
                    let body=try await api.post(["action":"state"],path:"filing")
                    let value=try JSONDecoder().decode(Library.self,from:body)
                    library=value
                    space=value.spaces.first(where:{$0.writable})?.id ?? ""
                    if space.isEmpty {note="需要管理员在图库文件夹分配一个可写的自建图库。"}
                }catch{note=error.localizedDescription}
            }
            .confirmationDialog("上传所选范围内的全部 \(assets?.count ?? 0) 项到 \(api.base.host ?? "")？",isPresented:$ask,titleVisibility:.visible){
                Button("开始上传"){
                    guard let assets else{return}
                    stop=false
                    job=Task{await upload(assets)}
                }
                Button("取消",role:.cancel){}
            }
        }
    }
    @MainActor func authorize() async {
        let mode=await PHPhotoLibrary.requestAuthorization(for:.readWrite)
        guard mode == .authorized || mode == .limited else {note="可在系统设置中允许 One Pic 读取选定照片。";return}
        var list=[Source(id:"all",name:"所有已授权的照片和视频",album:nil)]
        let albums=PHAssetCollection.fetchAssetCollections(with:.album,subtype:.any,options:nil)
        for i in 0..<albums.count {
            let a=albums.object(at:i)
            list.append(Source(id:a.localIdentifier,name:a.localizedTitle ?? "未命名",album:a))
        }
        sources=list
        note=mode == .limited ? "仅显示已授权项目，部分相册可能不可见。" : ""
        ready=true
    }
    @MainActor func upload(_ items:PHFetchResult<PHAsset>) async {
        var added=0,duplicates=0,failed=0
        defer{job=nil}
        note=""
        for i in 0..<items.count {
            if stop{break}
            let item=items.object(at:i)
            progress="正在处理 \(i+1) / \(items.count)"
            do {
                let parts=PHAssetResource.assetResources(for:item)
                let kind:PHAssetResourceType=item.mediaType == .video ? .video : .photo
                guard let main=parts.first(where:{$0.type==kind}) else {throw ClientError.reason("不支持的媒体")}
                var files=[main]
                if item.mediaSubtypes.contains(.photoLive){
                    guard let motion=parts.first(where:{$0.type == .pairedVideo}) else {throw ClientError.reason("实况视频缺失")}
                    files.append(motion)
                }
                for file in files{
                    if try await api.send(file,from:item,space:space,album:album){added+=1}else{duplicates+=1}
                }
            }catch{
                failed+=1
                note=error.localizedDescription
                if error is URLError || error is ClientError {break}
            }
        }
        if added>0 || duplicates>0 {
            do{_ = try await api.post(["action":"sync"])}catch{note="已接收的原件可通过重新扫描入库。"}
        }
        progress=(stop ? "已暂停。" : "")+"保存 \(added) 个文件，重复 \(duplicates) 个，失败 \(failed) 项。"
    }
}
