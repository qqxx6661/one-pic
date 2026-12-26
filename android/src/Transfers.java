package io.github.qqxx6661.onepic;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;

/** Android grants access only to the media picked by the user and the chosen destination. */
final class Transfers {
    private static final int PICK = 51, SAVE = 52;
    private final Activity activity;
    private final ExecutorService io;
    private ValueCallback<Uri[]> picker;
    private String pending;
    private boolean multiple;

    Transfers(Activity activity, ExecutorService io) {
        this.activity = activity;
        this.io = io;
    }

    private void message(String text) {
        activity.runOnUiThread(() -> Toast.makeText(activity.getApplicationContext(), text, Toast.LENGTH_LONG).show());
    }

    void cancel() {
        pending = null;
        if (picker != null) {
            ValueCallback<Uri[]> callback = picker;
            picker = null;
            callback.onReceiveValue(null);
        }
    }

    void pick(ValueCallback<Uri[]> callback, FileChooserParams params) {
        cancel();
        picker = callback;
        multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
        Intent choose = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"})
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        try {
            activity.startActivityForResult(choose, PICK);
        } catch (ActivityNotFoundException e) {
            cancel();
            message("系统没有可用的文件选择器。");
        }
    }

    void download(String origin, String url, String type) {
        if (!Endpoint.original(origin, url) || pending != null) return;
        pending = url;
        String mime = type != null && type.matches("(image|video)/[a-zA-Z0-9.+-]+") ? type : "application/octet-stream";
        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        String name = "OnePic-" + Uri.parse(url).getLastPathSegment().substring(0, 10) + (ext == null ? "" : "." + ext);
        try {
            activity.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType(mime)
                    .putExtra(Intent.EXTRA_TITLE, name), SAVE);
        } catch (ActivityNotFoundException e) {
            pending = null;
            message("系统没有可用的保存位置。");
        }
    }

    void result(int request, Intent data) {
        if (request == PICK && picker != null) {
            ValueCallback<Uri[]> callback = picker;
            picker = null;
            ArrayList<Uri> items = new ArrayList<>();
            if (data != null) {
                ClipData clip = data.getClipData();
                if (multiple && clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) add(items, clip.getItemAt(i).getUri());
                } else add(items, data.getData());
                if (items.isEmpty()) message("请选择照片或视频。");
            }
            callback.onReceiveValue(items.isEmpty() ? null : items.toArray(new Uri[0]));
        }
        if (request == SAVE && pending != null) {
            String url = pending;
            pending = null;
            if (data == null || data.getData() == null || !"content".equals(data.getData().getScheme())) return;
            String cookie = CookieManager.getInstance().getCookie(url);
            Uri dest = data.getData();
            message("正在保存原件，请保持应用打开。");
            io.execute(() -> save(activity.getApplicationContext(), url, dest, cookie));
        }
    }

    private void add(ArrayList<Uri> items, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return;
        try {
            String type = activity.getContentResolver().getType(uri);
            if (type != null && (type.startsWith("image/") || type.startsWith("video/"))) items.add(uri);
        } catch (RuntimeException ignored) { /* A provider may withdraw the grant before returning. */ }
    }

    private void save(Context context, String url, Uri dest, String cookie) {
        HttpURLConnection request = null;
        try {
            request = Connection.open(url);
            if (cookie != null) request.setRequestProperty("Cookie", cookie);
            if (request.getResponseCode() != 200) throw new IOException();
            long size = request.getContentLengthLong();
            long copied = 0;
            try (InputStream in = request.getInputStream();
                 OutputStream out = context.getContentResolver().openOutputStream(dest, "wt")) {
                if (out == null) throw new IOException();
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) >= 0; ) {
                    out.write(buf, 0, n);
                    copied += n;
                }
            }
            if (copied == 0 || (size >= 0 && copied != size)) throw new IOException();
            message("原件已保存");
        } catch (IOException | RuntimeException e) {
            message("保存未完成，请检查连接和登录状态后重试。");
        } finally {
            if (request != null) request.disconnect();
        }
    }
}
