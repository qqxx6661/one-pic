package io.github.qqxx6661.onepic;

import android.content.res.AssetManager;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/** A WebView belongs to exactly one server, or to the bundled read-only demo. */
final class GalleryClient extends WebViewClient {
    private final MainActivity activity;
    private final String origin;
    private final AssetManager assets;

    GalleryClient(MainActivity activity, String origin) {
        this.activity = activity;
        this.origin = origin;
        assets = activity.getAssets();
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (!Endpoint.allows(origin, url) || !request.isForMainFrame()) return true;
        if (Endpoint.original(origin, url)) {
            if (request.hasGesture()) activity.download(url, null);
            return true;
        }
        return !"/".equals(request.getUrl().getPath());
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (!Endpoint.allows(origin, url)) return denied();
        if (!Endpoint.DEMO.equals(origin)) return null;
        // There is no network fallback in demo mode, even for missing files.
        String path = request.getUrl().getEncodedPath();
        if ("/".equals(path)) path = "/index.html";
        if (path == null || !path.matches("/(index[.]html|icon[.]svg|(assets|thumbs|demo)/[A-Za-z0-9_-]+[.](css|js|mp4|webp))"))
            return denied();
        String mime = path.endsWith(".webp") ? "image/webp" : path.endsWith(".mp4") ? "video/mp4"
                : path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css"
                : path.endsWith(".svg") ? "image/svg+xml" : "text/html";
        try {
            InputStream in = assets.open("showcase" + path, AssetManager.ACCESS_RANDOM);
            Map<String, String> headers = new HashMap<>();
            int status = 200;
            int length = in.available();
            if (mime.equals("video/mp4")) {
                headers.put("Accept-Ranges", "bytes");
                for (Map.Entry<String,String> h : request.getRequestHeaders().entrySet()) {
                    if (!h.getKey().equalsIgnoreCase("Range") || !h.getValue().matches("bytes=[0-9]{1,9}-[0-9]{0,9}")) continue;
                    String[] range = h.getValue().substring(6).split("-", -1);
                    int start = Integer.parseInt(range[0]);
                    int end = range[1].isEmpty() ? length - 1 : Math.min(length - 1, Integer.parseInt(range[1]));
                    if (start > end || in.skip(start) != start) {
                        in.close();
                        return denied();
                    }
                    headers.put("Content-Range", "bytes " + start + "-" + end + "/" + length);
                    length = end - start + 1;
                    if (range[1].length() > 0) {
                        // Each reviewed video fixture is smaller than 1 MiB.
                        byte[] data = new byte[length];
                        try (java.io.DataInputStream bounded = new java.io.DataInputStream(in)) {
                            bounded.readFully(data);
                        }
                        in = new ByteArrayInputStream(data);
                    }
                    status = 206;
                    break;
                }
            }
            headers.put("Content-Length", Integer.toString(length));
            return new WebResourceResponse(mime, mime.startsWith("text/") ? "UTF-8" : null,
                    status, status == 206 ? "Partial Content" : "OK", headers, in);
        } catch (IOException e) {
            return denied();
        }
    }

    private static WebResourceResponse denied() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                null, new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        handler.cancel();
        activity.failed(view, "证书验证失败，请检查 HTTPS 地址和证书。");
    }

    @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) activity.failed(view, "无法打开图库，请检查网络和服务地址。");
    }

    @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (request.isForMainFrame()) activity.failed(view, "图库返回 HTTP " + response.getStatusCode() + "，请检查服务地址。");
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (!Endpoint.allows(origin, url)) return;
        activity.ready(view);
    }

    @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
        activity.failed(view, "系统已回收网页进程，请重新连接。");
        return true;
    }
}
