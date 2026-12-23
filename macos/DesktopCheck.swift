import AppKit
import WebKit
@MainActor
func desktopCheck(_ web: WKWebView) async {
    do {
        for _ in 0..<120 {
            if (try? await web.evaluateJavaScript("!!document.querySelector('.accountFields form')")) as? Bool == true { break }
            try await Task.sleep(nanoseconds:150_000_000)
        }
        let page = try await web.evaluateJavaScript("document.body.innerText.slice(0,180)")
        print("Page",page ?? "unavailable")
        let seed = CommandLine.arguments.contains("seed")
        let value:Any? = try await withCheckedThrowingContinuation { continuation in
            web.callAsyncJavaScript("""
            async function request(path, data) {
              const response = await fetch('/api/'+path, data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
              if(!response.ok)throw Error(path+' '+response.status)
              return response.status===204?null:response.json()
            }
            try {
              await request(seed?'setup':'login',{username:'check',password:'test desktop 42'})
              const filing = data => request('v1/filing',data)
              if(seed) {
                const {id:mount}=await request('v1/desktop',{action:'select'})
                const draft=await filing({action:'previewFolders',mount})
                if(!draft.rows.length || draft.root.selection.length)return 'premature import'
                await filing({action:'saveFolders',mount,base:draft.base,revision:draft.root.version,confirmWrite:true,
                  changes:draft.rows.map(r=>({path:r.path,token:r.token,role:'album',name:'照片与视频',access:'rw'}))})
              }
              const directory=(await filing({action:'directories'})).roots[0]
              if(!directory.rows.some(r=>r.name==='照片与视频') || !directory.selection[0].managed)return 'lost folder rules'
              const folders=(await request('v1/folders')).folders
              if(folders.length!==1 || folders[0].mode!==(seed?'rw':'ro'))return 'unexpected scope '+JSON.stringify(folders)
              const items=await request('media')
              if(items.length!==4)return 'missing media'
              const photo=items.find(f=>f.title==='pic.webp')
              for(const item of items){
                const image=await fetch(item.poster)
                if(!image.ok || (await image.blob()).size<64)return 'failed preview '+item.title+' '+image.status
              }
              if(seed) {
                await request('v1/plugins/ocr/install',{action:'install',confirm:'install'})
                await request('v1/inference',{target:'scenes',action:'install'})
                await request('v1/inference',{target:'duplicates',action:'install'})
                await request('v1/media/'+photo.id+'/trash',{confirm:'trash',version:photo.version})
                const trash=(await request('v1/folders')).trash
                if(trash.length!==1)return 'trash failure'
                await request('v1/trash/'+trash[0].id+'/restore',{confirm:'restore'})
                await request('v1/folders/'+folders[0].id,{mode:'ro',previous:'rw',revision:folders[0].revision})
                await request('v1/desktop',{action:'models'})
                for (const target of ['photo','video']) {
                  await request('v1/inference',{target,action:'install'})
                  await request('v1/vision/batch',{action:'start',scope:'all',target})
                }
                await request('v1/inference',{target:'photo',action:'enhanced',enabled:true})
                await request('v1/ocr/batch',{action:'start',kind:'all',scope:'all'})
                for (const name of ['scenes','duplicates'])await request('v1/'+name+'/batch',{action:'start',scope:'all'})
                let stats
                for(let i=0;i<220;i++){
                  const o=await request('v1/ocr/status',{ids:[]})
                  const v=await request('v1/inference')
                  stats=[o.counts,v.counts,v.video.counts,v.scenes.counts,v.duplicates.counts]
                  if(stats.every(c=>!c.running && !c.queued))break
                  await new Promise(resolve=>setTimeout(resolve,500))
                }
                if(stats.map(c=>c.complete).join(',')!=='4,3,1,1,3')return 'queue results '+JSON.stringify(stats)
                const hits=await request('v1/search/ocr',{query:'Shanghai'})
                const han=await request('v1/search/ocr',{query:'上海'})
                if(!hits.hits.length || !han.hits.length)return 'OCR output '+ JSON.stringify((await request('v1/search/ocr',{query:'',mediaId:items.find(f=>f.title==='test-label.jpg').id})).hits.map(x=>x.text))
                const matches=[], candidates=[]
                for(const query of ['旅行','绿色的火车在海边行驶','落日下的渔船']){
                  const found=await request('v1/search/vision',{query,broad:true})
                  matches.push(found.media.find(m=>m.video)?.atMs)
                  candidates.push(found.media.map(m=>m.title))
                }
                if(!Number.isFinite(matches[0]) || matches[1]!==10000 || matches[2]!==15000)
                  return 'unexpected travel, train, sunset hits '+JSON.stringify({matches,candidates})
              }else{
                if(photo.writable || !(await request('v1/ocr')).engine)return 'lost state'
                const info=await request('v1/inference')
                if(!info.scenes.installed || !info.duplicates.installed)return 'lost plugins'
                if(localStorage.getItem('onepic:disk-collapsed')!=='true')return 'lost appearance'
                await request('v1/folders/'+folders[0].id,{mode:'rw',previous:'ro',confirmWrite:true,revision:folders[0].revision})
                if(!(await request('media')).find(f=>f.id===photo.id)?.writable)return 'read-write switch'
              }
              return 'OK'
            } catch(error) {return error.message}
            """,arguments:["seed":seed],in:nil,in:.page) { result in continuation.resume(with:result) }
        }
        guard value as? String == "OK" else {print("Desktop validation failed",value ?? "empty");exit(1)}
        web.reload()
        for _ in 0..<100 {
            if (try? await web.evaluateJavaScript("!!document.querySelector('nav button[aria-label=插件中心]') && !!document.querySelector('.openTile')")) as? Bool == true {
                if seed {
                    let clicked = try await web.evaluateJavaScript("!!document.querySelector('button[aria-label=收起侧栏]') && (document.querySelector('button[aria-label=收起侧栏]').click(),true)")
                    guard clicked as? Bool == true else { print("No sidebar toggle"); exit(1) }
                    try await Task.sleep(nanoseconds:500_000_000)
                }
                print("PASS sandboxed desktop",seed ? "setup, HEIC, photos, videos, trash, restore, permissions, OCR, scenes, duplicates, SigLIP" : "login, restored bookmarks, plugins and permissions")
                NSApp.terminate(nil)
                return
            }
            try await Task.sleep(nanoseconds:200_000_000)
        }
        print("No gallery",try await web.evaluateJavaScript("document.body.innerText.slice(0,350)") ?? "-")
    } catch { print("WebKit failure",error) }
    exit(1)
}
