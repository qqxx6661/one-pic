// Only the parent process can supply bookmarks. The HTTP API accepts neither
// local paths nor bookmarks. Keep all mutation entry points descriptor-relative.
#import <Foundation/Foundation.h>
#include <node_api.h>
#include <sys/stat.h>
#include <sys/resource.h>
#include <fcntl.h>
#include <unistd.h>
#include <libproc.h>
#include <mach/mach.h>

static napi_value fail(napi_env env) {
    napi_throw_error(env, NULL, "Desktop operation refused");
    return NULL;
}
static bool stringArg(napi_env env, napi_value value, char *out, size_t size) {
    size_t len;
    return napi_get_value_string_utf8(env,value,NULL,0,&len)==napi_ok && len < size &&
        napi_get_value_string_utf8(env,value,out,size,NULL)==napi_ok && len==strlen(out);
}
static napi_value resolveBookmark(napi_env env,napi_callback_info info) {
    @autoreleasepool {
        napi_value arg,result;
        size_t count=1, size;
        void *bytes;
        napi_get_cb_info(env,info,&count,&arg,NULL,NULL);
        if(count!=1 || napi_get_buffer_info(env,arg,&bytes,&size)!=napi_ok) return fail(env);
        // Default (implicit) security scope is for passing a user-selected
        // file between processes. Only Swift retains persistent bookmarks.
        NSURL *url=[NSURL URLByResolvingBookmarkData:[NSData dataWithBytes:bytes length:size]
                   options:NSURLBookmarkResolutionWithoutUI|NSURLBookmarkResolutionWithoutMounting
                   relativeToURL:nil bookmarkDataIsStale:NULL error:nil];
        if(!url.isFileURL) return fail(env);
        napi_create_string_utf8(env,url.fileSystemRepresentation,NAPI_AUTO_LENGTH,&result);
        return result;
    }
}
static bool matches(int parent,const char *file,const char *stamp) {
    struct stat st;
    if(fstatat(parent,file,&st,AT_SYMLINK_NOFOLLOW) || !S_ISREG(st.st_mode) || st.st_nlink!=1) return false;
    char s[192];
    snprintf(s,sizeof(s),"%u:%llu:%lld:%lld",(unsigned)st.st_dev,(unsigned long long)st.st_ino,
      (long long)st.st_size,(long long)st.st_mtimespec.tv_sec*1000000000+st.st_mtimespec.tv_nsec);
    return !strcmp(s,stamp);
}
static napi_value modify(napi_env env,napi_callback_info info) {
    napi_value args[5],result;
    size_t n=5;
    char action[12],parent[PATH_MAX],name[NAME_MAX+1],id[37],stamp[192],dir[80];
    napi_get_cb_info(env,info,&n,args,NULL,NULL);
    if(n!=5 || !stringArg(env,args[0],action,sizeof(action)) || !stringArg(env,args[1],parent,sizeof(parent)) ||
        !stringArg(env,args[2],name,sizeof(name)) || !stringArg(env,args[3],id,sizeof(id)) ||
        !stringArg(env,args[4],stamp,sizeof(stamp)) || !name[0] || name[0]=='.' || strchr(name,'/') ||
        strlen(id)!=36 || strspn(id,"abcdef0123456789-")!=36) return fail(env);
    snprintf(dir,sizeof(dir),".onepic-trash-%s",id);
    const int flags=O_DIRECTORY|O_RDONLY|O_NOFOLLOW_ANY|O_CLOEXEC;
    int p=open(parent,flags);
    if(p<0) return fail(env);
    bool trash=!strcmp(action,"trash"), ok=false;
    if(trash && mkdirat(p,dir,0700)) {close(p); return fail(env);}
    int bin=openat(p,dir,flags);
    if(bin>=0) {
        // RENAME_EXCL never replaces a file, including a same-named file
        // created after the user opened the confirmation dialog.
        if(trash && matches(p,name,stamp))
            ok=renameatx_np(p,name,bin,"original",RENAME_EXCL)==0;
        if(!trash && matches(bin,"original",stamp)){
            if(!strcmp(action,"restore")) ok=renameatx_np(bin,"original",p,name,RENAME_EXCL)==0;
            if(!strcmp(action,"purge")) ok=unlinkat(bin,"original",0)==0;
        }
        close(bin);
    }
    if(trash!=ok) unlinkat(p,dir,AT_REMOVEDIR);
    close(p);
    if(!ok) return fail(env);
    napi_get_boolean(env,true,&result);
    return result;
}
static void number(napi_env env,napi_value obj,const char *key,double value){
    napi_value v;
    napi_create_double(env,value,&v);
    napi_set_named_property(env,obj,key,v);
}
static napi_value usage(napi_env env,napi_callback_info info){
    napi_value arg,obj;
    size_t n=1;
    int32_t pid;
    napi_get_cb_info(env,info,&n,&arg,NULL,NULL);
    napi_create_object(env,&obj);
    if(n==1 && napi_get_value_int32(env,arg,&pid)==napi_ok && pid>0){
        struct proc_taskinfo t;
        if(proc_pidinfo(pid,PROC_PIDTASKINFO,0,&t,sizeof(t))==sizeof(t)){
            number(env,obj,"rss",t.pti_resident_size);
            number(env,obj,"cpuMs",(t.pti_total_user+t.pti_total_system)/1e6);
        }
    } else {
        struct rusage r;
        if(getrusage(RUSAGE_CHILDREN,&r)==0)
            number(env,obj,"children",(r.ru_utime.tv_sec+r.ru_stime.tv_sec)*1000.0+(r.ru_utime.tv_usec+r.ru_stime.tv_usec)/1000.0);
        vm_statistics64_data_t v;
        mach_msg_type_number_t size=HOST_VM_INFO64_COUNT;
        mach_port_t host=mach_host_self();
        if(host_statistics64(host,HOST_VM_INFO64,(host_info64_t)&v,&size)==KERN_SUCCESS)
            number(env,obj,"available",(double)(v.free_count+v.inactive_count)*vm_page_size);
        mach_port_deallocate(mach_task_self(),host);
    }
    return obj;
}
// This private child has closed its catalog and inference sessions. Avoid
// running ONNX Runtime static C++ destructors against torn-down Node workers.
static napi_value finish(napi_env env,napi_callback_info info){
    _exit(0);
}
NAPI_MODULE_INIT(){
    napi_property_descriptor fields[]={
        {"resolve",NULL,resolveBookmark,NULL,NULL,NULL,napi_default,NULL},
        {"modify",NULL,modify,NULL,NULL,NULL,napi_default,NULL},
        {"finish",NULL,finish,NULL,NULL,NULL,napi_default,NULL},
        {"usage",NULL,usage,NULL,NULL,NULL,napi_default,NULL}
    };
    napi_define_properties(env,exports,sizeof(fields)/sizeof(fields[0]),fields);
    return exports;
}
